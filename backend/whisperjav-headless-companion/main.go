package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	_ "modernc.org/sqlite"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const plugin = "whisperjav-headless-companion"

type M = map[string]any
type Connection struct {
	Scheme, Host, Dir string
	Port              int
	SessionCookie     *http.Cookie
}
type Options struct {
	Language, Pipeline, Model, Provider, TranslationModel, Target, Format string
}

const maxExtractions = 5

type Settings struct {
	ExtractionConcurrency int
	GenerateOnCreate      bool
	URL                   string
	Defaults              Options
}
type Payload struct {
	Scope                                    Scope
	MatchAudio                               bool
	State                                    string
	Stamp                                    string
	Edits                                    []Edit
	IDs                                      []string
	ID, Scene, File, Source, Hash, Mode, Key string
	ClearKey, Confirm                        bool
	Track                                    int
	Page                                     int
	Settings                                 Settings
	Options                                  Options
}
type Request struct {
	Operation string
	Payload   Payload
}
type App struct {
	feed           *subscription
	wake           chan struct{}
	delivery       sync.Mutex
	queue          *queueProgress
	db             *sql.DB
	dir, base, key string
	cookie         *http.Cookie
	cfg            Settings
}

var client = &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func encode(v any) string {
	b, e := json.Marshal(v)
	if e != nil {
		panic(e)
	}
	return string(b)
}
func fail(s string) { panic(errors.New(s)) }
func check(e error, code string) {
	if e != nil {
		fail(code)
	}
}
func now() int64 { return time.Now().Unix() }
func main() {
	syscall.Umask(0077)
	if len(os.Args) > 1 && os.Args[1] == "timer" {
		runTimer()
		return
	}
	reply := M{"version": 1, "ok": false}
	defer func() {
		if e := recover(); e != nil {
			reply["error"] = safe(e)
		}
		json.NewEncoder(os.Stdout).Encode(M{"output": reply})
	}()
	var in struct {
		Server Connection `json:"server_connection"`
		Args   struct {
			Request
			HookContext struct{ ID json.Number } `json:"hookContext"`
		}
	}
	check(json.NewDecoder(io.LimitReader(os.Stdin, 2*maxSub)).Decode(&in), "input")
	c := in.Server
	if !filepath.IsAbs(c.Dir) || c.Port < 1 {
		fail("input")
	}
	if c.Host == "" || c.Host == "0.0.0.0" {
		c.Host = "127.0.0.1"
	}
	if c.Host == "::" {
		c.Host = "::1"
	}
	if c.Scheme == "" {
		c.Scheme = "http"
	}
	a := &App{dir: filepath.Join(c.Dir, "plugin-data", plugin), base: c.Scheme + "://" + net.JoinHostPort(c.Host, strconv.Itoa(c.Port)), cookie: c.SessionCookie}
	if in.Args.Operation == "scene.created" {
		// Stash waits for hooks. Never open the full database or call GraphQL here.
		reply["data"] = a.tryTimer()
		a.recordScene(in.Args.HookContext.ID.String())
		reply["ok"] = true
		return
	}
	a.open()
	defer a.db.Close()
	switch in.Args.Operation {
	case "batch.start", "batch.resume", "batch.retry", "submit", "retry", "resync", "replace", "sync", "settings.panel":
		a.tryTimer()
	}
	reply["data"] = a.handle(in.Args.Request)
	reply["ok"] = true
}
func safe(v any) string {
	if s, ok := v.(error); ok && len(s.Error()) < 60 && !strings.ContainsAny(s.Error(), " /:\n") {
		return s.Error()
	}
	return "internal"
}
func (a *App) open() {
	for _, d := range []string{"", "temp", "artifacts", "backups"} {
		check(os.MkdirAll(filepath.Join(a.dir, d), 0700), "storage")
	}
	u := url.URL{Scheme: "file", Path: filepath.Join(a.dir, "companion.sqlite")}
	db, e := sql.Open("sqlite", u.String()+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	check(e, "storage")
	a.db = db
	db.SetMaxOpenConns(1)
	a.exec(`CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,scene TEXT,file TEXT,body TEXT NOT NULL,due INTEGER, cancel INTEGER DEFAULT 0);
 CREATE UNIQUE INDEX IF NOT EXISTS active ON jobs(file) WHERE due IS NOT NULL;
 CREATE INDEX IF NOT EXISTS pending ON jobs(due);
 CREATE TABLE IF NOT EXISTS subtitle_sources(
   file TEXT NOT NULL, language TEXT NOT NULL, format TEXT NOT NULL, hash TEXT NOT NULL,
   role TEXT NOT NULL, PRIMARY KEY(file,language,format)
 );`)
	a.batchSchema()
	if a.value("sources_initialized") == "" {
		a.importSources()
	}
	a.loadSettings()
}

func (a *App) loadSettings() {
	a.cfg = Settings{Defaults: Options{Format: "srt"}}
	a.key = ""
	var saved struct {
		Settings Settings
		Key      string
	}
	if s := a.value("config"); s != "" {
		check(json.Unmarshal([]byte(s), &saved), "storage")
		a.cfg = saved.Settings
		a.key = saved.Key
	}
	if a.cfg.ExtractionConcurrency < 1 || a.cfg.ExtractionConcurrency > maxExtractions {
		a.cfg.ExtractionConcurrency = 1
	}
}
func (a *App) exec(q string, args ...any) sql.Result {
	r, e := a.db.Exec(q, args...)
	check(e, "storage")
	return r
}
func (a *App) value(k string) string {
	var s string
	e := a.db.QueryRow("SELECT v FROM kv WHERE k=?", k).Scan(&s)
	if e != sql.ErrNoRows {
		check(e, "storage")
	}
	return s
}
func (a *App) set(k, v string) { a.exec("INSERT OR REPLACE INTO kv VALUES(?,?)", k, v) }
func (a *App) gql(q string, vars M, out any) {
	req, e := http.NewRequest("POST", a.base+"/graphql", strings.NewReader(encode(M{"query": q, "variables": vars})))
	check(e, "stash")
	req.Header.Set("Content-Type", "application/json")
	if a.cookie != nil {
		req.AddCookie(a.cookie)
	}
	r, e := client.Do(req)
	check(e, "stash")
	defer r.Body.Close()
	var res struct {
		Data   json.RawMessage
		Errors []any
	}
	check(json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&res), "stash")
	if len(res.Errors) > 0 || len(res.Data) == 0 || bytes.Equal(res.Data, []byte("null")) {
		fail("stash")
	}
	check(json.Unmarshal(res.Data, out), "stash")
}
func address(s string) string {
	s = strings.TrimRight(strings.TrimSpace(s), "/")
	u, e := url.Parse(s)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") {
		fail("address")
	}
	return s
}
func (a *App) handle(req Request) any {
	p := req.Payload
	switch req.Operation {
	case "settings.panel":
		return M{"Settings": a.cfg, "Configured": a.key != "", "Sync": a.timerStatus()}
	case "settings.get":
		return M{"Settings": a.cfg, "Configured": a.key != ""}
	case "sync.status":
		return a.timerStatus()
	case "sync.start":
		a.set("timer_enabled", "1")
		a.ensureTimer()
		return a.timerStatus()
	case "sync.stop":
		a.set("timer_enabled", "0")
		return a.timerStatus()
	case "resume":
		a.ensureTimer()
		return true
	case "settings.save":
		c := p.Settings
		// Older clients omit the setting when saving unrelated options.
		if c.ExtractionConcurrency == 0 {
			c.ExtractionConcurrency = a.cfg.ExtractionConcurrency
		}
		if c.ExtractionConcurrency < 1 || c.ExtractionConcurrency > maxExtractions {
			fail("input")
		}
		c.URL = address(c.URL)
		if c.URL != a.cfg.URL || p.ClearKey {
			a.key = ""
		}
		if p.Key != "" {
			a.key = p.Key
		}
		tx, err := a.db.Begin()
		check(err, "storage")
		defer tx.Rollback()
		_, err = tx.Exec("INSERT OR REPLACE INTO kv VALUES('config',?)", encode(M{"Settings": c, "Key": a.key}))
		check(err, "storage")
		if !c.GenerateOnCreate || a.cfg.URL != c.URL {
			_, err = tx.Exec("DELETE FROM kv WHERE k GLOB 'ingest:*'")
			check(err, "storage")
		}
		_, err = tx.Exec("DELETE FROM kv WHERE k IN ('ingest_problem','ingest_retry')")
		check(err, "storage")
		check(tx.Commit(), "storage")
		return true
	case "test":
		return a.capabilities()
	case "cards":
		return a.cards(p.IDs)
	case "subtitles.read", "subtitles.save":
		return a.subtitles(p, req.Operation == "subtitles.save")
	case "scene", "scene.files":
		return a.inspect(p, req.Operation == "scene")
	case "download", "delete":
		return a.manage(p, req.Operation)
	case "batch.scope":
		return a.draft(p.Scope)
	case "batch.preview", "batch.start":
		return a.plan(p, req.Operation == "batch.start")
	case "batch.details":
		return a.batchDetails(p)
	case "batch.pause", "batch.resume", "batch.cancel", "batch.retry":
		return a.batchAction(req.Operation, p)
	case "submit":
		return a.submit(p)
	case "jobs":
		return a.list(p)
	case "cancel", "retry", "resync", "replace", "clear":
		return a.action(req.Operation, p)
	case "sync":
		a.refreshRemote()
		return a.syncProgress()
	case "worker":
		return a.worker()
	}
	fail("input")
	return nil
}
