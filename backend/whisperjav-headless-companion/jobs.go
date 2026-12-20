package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

type Job struct {
	Held                                              bool               `json:",omitempty"`
	WaitSeconds                                       *int64             `json:",omitempty"`
	ExtractSeconds                                    float64            `json:",omitempty"`
	ExtractPercent                                    *int               `json:",omitempty"`
	UploadSeconds                                     float64            `json:",omitempty"`
	SyncSeconds                                       float64            `json:",omitempty"`
	RemoteSeconds                                     map[string]float64 `json:",omitempty"`
	Batch                                             string
	ID, Scene, File, Code, Label, Stamp, Server, Mode string
	UploadBase                                        string
	Tags                                              []string
	Options                                           Options
	Source                                            Caption
	Track                                             int
	Limit, Created                                    int64
	Status, Stage, RemoteID, Problem, RemoteError     string
	Percent                                           *float64
	Attempt, Warnings, Failures                       int
	Active, Cancel, TranslationRetry                  bool
	Artifacts                                         []Artifact
}

func (a *App) lock(name string) func() {
	release := a.tryLock(name)
	if release == nil {
		fail("busy")
	}
	return release
}
func (a *App) tryLock(name string) func() {
	f, e := os.OpenFile(filepath.Join(a.dir, name+".lock"), os.O_CREATE|os.O_RDWR, 0600)
	check(e, "storage")
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return nil
	}
	return func() { f.Close() }
}
func (a *App) submit(p Payload) any {
	if !slices.Contains([]string{"generate", "both", "translate"}, p.Mode) || !slices.Contains([]string{"srt", "vtt"}, p.Options.Format) {
		fail("input")
	}
	m := a.media(p.Scene, p.File, p.Mode != "translate")
	if m.Stamp == "" {
		fail("ambiguous")
	}
	c := a.capabilities()
	o := p.Options
	if p.Mode != "generate" && len(c.Providers) == 0 {
		fail("translation")
	}
	j := Job{ID: fmt.Sprintf("%x", rand.Text()), Scene: m.Scene.ID, File: m.File.ID, Stamp: m.Stamp, Server: a.cfg.URL, Code: strings.TrimSpace(m.Scene.Code), Label: strings.TrimSpace(m.Scene.Code + " " + m.Scene.Title), Mode: p.Mode, Options: o, Created: now(), Limit: c.Max_upload_mb << 20, Status: "pending", Active: true, Artifacts: []Artifact{}}
	prepareInput(m, p, &j)
	defer a.lock("submit")()
	var prior string
	e := a.db.QueryRow("SELECT body FROM jobs WHERE file=? AND due IS NOT NULL", j.File).Scan(&prior)
	if e == nil {
		old := decode(prior)
		if old.Mode == j.Mode && old.Options == o && old.Track == j.Track && old.Source.Hash == j.Source.Hash && old.Server == j.Server && old.Stamp == j.Stamp {
			return old
		}
		fail("busy")
	}
	if e != sql.ErrNoRows {
		check(e, "storage")
	}
	a.exec("INSERT INTO jobs(id,scene,file,body,due) VALUES(?,?,?,?,0)", j.ID, j.Scene, j.File, encode(j))
	a.dispatch()
	return j
}
func decode(s string) Job { var j Job; check(json.Unmarshal([]byte(s), &j), "storage"); return j }
func (a *App) get(id string) Job {
	var body string
	var cancel bool
	check(a.db.QueryRow("SELECT body,cancel FROM jobs WHERE id=?", id).Scan(&body, &cancel), "missing")
	j := decode(body)
	j.Cancel = cancel
	return j
}
func (a *App) save(j Job, next int64) {
	var due any
	if j.Active {
		due = next
	}
	// Preserve a notification that arrived while the REST request was in flight.
	_, e := a.db.Exec("UPDATE jobs SET body=?,due=CASE WHEN (due=-1 OR (cancel=1 AND NOT ?)) AND ? IS NOT NULL THEN 0 ELSE ? END,phase=? WHERE id=?", encode(j), j.Cancel, due, due, phase(j), j.ID)
	check(e, "busy")
}
func (a *App) list(p Payload) M {
	if p.Scene == "" {
		return a.overview(p.Page)
	}
	var total, active int
	check(a.db.QueryRow("SELECT count(*),count(due) FROM jobs WHERE scene=?", p.Scene).Scan(&total, &active), "storage")
	rows, e := a.db.Query("SELECT body,cancel FROM jobs WHERE scene=? ORDER BY rowid DESC LIMIT 20 OFFSET ?", p.Scene, max(0, p.Page-1)*20)
	check(e, "storage")
	defer rows.Close()
	items := []Job{}
	for rows.Next() {
		var s string
		var cancel bool
		check(rows.Scan(&s, &cancel), "storage")
		j := decode(s)
		j.Cancel = cancel
		items = append(items, j)
	}
	check(rows.Err(), "storage")

	result := M{"Items": items, "Total": total, "Active": active}
	result["Configured"] = a.cfg.URL != ""
	var completed bool
	check(a.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE scene=? AND due IS NULL
			AND (phase='ready' OR (batch='' AND json_extract(body,'$.Status')='succeeded')))`, p.Scene).Scan(&completed), "storage")
	result["Completed"] = completed
	result["Running"] = false
	if active > 0 {
		var running bool
		check(a.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE scene=? AND due IS NOT NULL AND (cancel=1 OR json_extract(body,'$.Status') NOT IN ('waiting','pending','queued')))`, p.Scene).Scan(&running), "storage")
		result["Running"] = running
	}
	return result
}

// Bound the number of lock files even when history is cleared. A hash collision
// only postpones the other operation until the next pass.
func lockKey(kind, id string) string { return kind + "-" + digest([]byte(id))[:3] }

// Reserve native uploads independently from remote progress and delivery.
// Release the lock before asking Stash to start the worker.
func (a *App) reserveUpload() (Job, bool) {
	release := a.tryLock("worker")
	if release == nil {
		return Job{}, true
	}
	defer release()
	id := a.nextJob()
	if id == "" {
		return Job{}, false
	}
	r := a.exec("INSERT INTO kv VALUES('dispatch',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE CAST(kv.v AS INTEGER)<=?", now()+90, now())
	if n, _ := r.RowsAffected(); n == 0 {
		return Job{}, true
	}
	return a.get(id), true
}

func (a *App) dispatch() bool {
	j, pending := a.reserveUpload()
	if j.ID == "" {
		return pending
	}
	if j.Label == "" {
		j.Label = "Scene " + j.Scene
	}
	var out struct{ RunPluginTask string }
	a.gql(`mutation($args:Map!,$description:String!){runPluginTask(plugin_id:"`+plugin+`",task_name:"Synchronize subtitles",description:$description,args_map:$args)}`, M{"args": M{"operation": "worker"}, "description": "WhisperJAV · " + j.Label}, &out)
	return true
}
func (a *App) worker() any {
	// Yield to the native queue between steps without waiting for the timer.
	chain := false
	defer func() {
		if chain && a.timerEnabled() {
			a.kick()
		}
	}()
	defer a.lock("worker")()
	defer a.set("dispatch", "0")
	work := a.claimWork()
	for _, item := range work {
		chain = chain || item.job.Batch != ""
	}
	a.queue = newQueueProgress(work, os.Stderr)
	return a.runWork(work)
}

func canWait(j Job) bool {
	if j.Cancel || !j.Active || j.Problem != "" || (j.Status != "running" && j.Status != "queued") {
		return false
	}
	for _, x := range j.Artifacts {
		if x.State == "pending" || x.State == "scanning" || transient(x.Problem) {
			return false
		}
	}
	return true
}

// Resume short polling on startup and disconnect. Keep provider backoff intact.
func (a *App) refreshRemote() {
	a.exec(`UPDATE jobs SET due=0 WHERE due>? AND phase!='waiting' AND json_extract(body,'$.RemoteID')!=''
 AND json_extract(body,'$.Failures')=0 AND json_extract(body,'$.Status') IN ('running','queued')`, now()+5)
}

// Reconcile already submitted jobs without adding entries to Stash's task history.
func (a *App) syncProgress() bool {
	worked := a.reconcile()
	return a.dispatch() || worked
}

// Bound REST work per pass independently of FFmpeg concurrency and queue size.
const reconciliationPageSize = 5

func (a *App) reconcile() bool {
	release := a.tryLock("reconcile")
	if release == nil {
		return false
	}
	defer release()
	// Close the cursor before work: the process has one SQLite connection.
	rows, err := a.db.Query(`SELECT id FROM jobs WHERE due IS NOT NULL AND phase!='waiting' AND due<=?
 AND json_extract(body,'$.RemoteID')!='' ORDER BY cancel DESC,due,rowid LIMIT ?`, now(), reconciliationPageSize*2)
	check(err, "storage")
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		check(rows.Scan(&id), "storage")
		ids = append(ids, id)
	}
	check(rows.Err(), "storage")
	rows.Close()
	count := 0
	for _, id := range ids {
		if a.process(id, Plan{}, true) {
			count++
		}
		if count >= reconciliationPageSize {
			break
		}
	}
	return count > 0
}

func (a *App) process(id string, plan Plan, remote bool) bool {
	release := a.tryLock(lockKey("job", id))
	if release == nil {
		return false
	}
	defer release()
	// A worker may have completed this item since selection.
	var eligible bool
	check(a.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND due IS NOT NULL AND due<=? AND phase!='waiting')`, id, now()).Scan(&eligible), "storage")
	if !eligible {
		return false
	}
	if remote {
		a.exec("UPDATE jobs SET due=0 WHERE id=? AND due=-1", id)
	}
	j := a.get(id)
	if remote && j.RemoteID == "" {
		return false
	}
	if j.WaitSeconds == nil && j.Created > 0 && !j.Cancel && (j.Status == "pending" || j.Status == "waiting") {
		wait := max(0, now()-j.Created)
		j.WaitSeconds = &wait
	}
	delay := int64(5)
	func() {
		defer func() {
			if err := recover(); err != nil {
				j.Problem = safe(err)
				if j.RemoteID != "" && (j.Problem == "http_404" || j.Problem == "http_410") {
					j.Problem = "remote_missing"
				}
				if j.Batch != "" && j.Status == "waiting" && slices.Contains([]string{"media", "audio", "no_track"}, j.Problem) {
					j.Status = "skipped"
					j.Active = false
					return
				}
				j.Failures++
				if transient(j.Problem) {
					delay = int64(min(300, 5<<min(6, j.Failures)))
				} else {
					j.Active = false
				}
			}
		}()
		j.Problem = ""
		if j.Status == "waiting" && !j.Cancel {
			if j.Server != a.cfg.URL {
				fail("server_changed")
			}
			a.prepareBatch(&j, plan)
			if !j.Active {
				return
			}
			j.Cancel = a.get(j.ID).Cancel
		}
		a.advance(&j)
		j.Failures = 0
		// SSE reports remote work, never local scans, delivery retries or cancellation.
		if remote && a.streamLive() && canWait(j) {
			delay = 60
		}

	}()
	a.blockBatch(j)
	a.save(j, now()+delay)
	if !j.Active && (j.Status == "canceled" || j.Problem == "limit" || j.Problem == "http_413" || j.Problem == "http_422") {
		os.Remove(a.input(j))
	}
	return true
}
func transient(code string) bool {
	return slices.Contains([]string{"network", "http_503", "http_502", "http_504", "http_429", "stash"}, code)
}
func (a *App) input(j Job) string { return filepath.Join(a.dir, "temp", j.ID) }
func (a *App) advance(j *Job) {
	if j.Cancel && j.RemoteID == "" && j.Status != "uploading" {
		j.Status = "canceled"
		j.Active = false
		return
	}
	if j.Server != a.cfg.URL {
		fail("server_changed")
	}
	// A completed task can finish local scans after the remote record expires.
	if j.Status == "succeeded" || j.Status == "failed" {
		j.Active = false
		if !j.Cancel {
			a.syncArtifacts(j)
		}
		return
	}
	if j.RemoteID == "" {
		m := a.media(j.Scene, j.File, false)
		if m.Stamp != j.Stamp {
			fail("changed")
		}
		path := a.input(*j)
		if j.Status != "uploading" {
			j.Status = "preparing"
			j.ExtractSeconds, j.ExtractPercent = 0, nil
			a.save(*j, now()+90)
			a.extract(m, j, path)
			if j.Mode != "translate" {
				a.save(*j, now()+90)
			}
		}
		// Only extraction runs in parallel. Recheck cancellation and file identity
		// after waiting for another upload, before freezing the first request.
		a.delivery.Lock()
		defer a.delivery.Unlock()
		if j.Status != "uploading" {
			if a.get(j.ID).Cancel {
				j.Status = "canceled"
				j.Active = false
				return
			}
			if a.media(j.Scene, j.File, false).Stamp != j.Stamp {
				fail("changed")
			}
			// Freeze the multipart metadata before the first attempt. Explicit tags
			// participate in Headless request identity, including after a restart.
			j.UploadBase = uploadBase(j.Code, j.Scene)
			j.Tags = []string{"Stash"}
			j.Status = "uploading"
			a.save(*j, now()+90)
		}
		func() {
			defer measure(&j.UploadSeconds)()
			j.RemoteID = a.upload(j, path)
		}()
		j.Status = "queued"
		a.save(*j, now()+5)
		os.Remove(path)
	}
	var r Remote
	route := "tasks/" + j.RemoteID
	a.api("GET", route, &r)
	if r.ID != j.RemoteID {
		fail("response")
	}
	j.Cancel = a.get(j.ID).Cancel
	if !j.Cancel && j.Status == "retrying" && r.Status == "failed" && r.Attempt == j.Attempt {
		var reply any
		a.api("POST", route+"/retry", &reply)
		j.Status = "queued"
		j.RemoteSeconds, j.Stage, j.Percent = nil, "", nil
		return
	}
	if j.Cancel && (r.Status == "queued" || r.Status == "running") {
		var reply any
		a.api("POST", route+"/cancel", &reply)
		j.Status = "canceling"
		return
	}
	j.RemoteSeconds = r.StageSeconds
	j.Status = r.Status
	j.Held = r.Held
	j.Stage = r.Stage
	j.Percent = r.Progress.Percent
	j.Attempt = r.Attempt
	j.TranslationRetry = r.Translation_retry
	j.RemoteError = remoteError(r.Error)
	j.Warnings = len(r.Warnings)
	switch j.Status {
	case "queued", "running", "canceling":
		j.Active = true
	case "failed", "succeeded", "canceled":
		j.Active = false
	default:
		fail("response")
	}
	if j.Cancel || j.Status == "canceled" {
		return
	}
	for _, x := range r.Artifacts {
		if !identifier.MatchString(x.ID) || x.Format != j.Options.Format || !langCode.MatchString(x.Language) || (x.Role != "original" && x.Role != "translation") {
			continue
		}
		if slices.ContainsFunc(j.Artifacts, func(v Artifact) bool { return v.ID == x.ID }) {
			continue
		}
		x = Artifact{ID: x.ID, Role: x.Role, Language: x.Language, Format: x.Format, Size: x.Size, Partial: x.Partial, State: "pending"}
		if x.Partial {
			x.State = "partial"
		}
		j.Artifacts = append(j.Artifacts, x)
	}
	if j.Status == "succeeded" && len(j.Artifacts) == 0 {
		j.Problem = "empty"
	}
	a.syncArtifacts(j)
}
func (a *App) syncArtifacts(j *Job) {
	for i := range j.Artifacts {
		x := &j.Artifacts[i]
		if x.State == "pending" || x.State == "scanning" {
			if !a.syncOne(j, x, false) {
				j.Active = true
				continue
			}
		}
		if transient(x.Problem) {
			x.Attempts++
			if x.Attempts <= 3 {
				if x.Scan != "" {
					x.State = "scanning"
				} else {
					x.State = "pending"
				}
				j.Active = true
			}
		}
		if x.State == "scanning" {
			j.Active = true
		}
	}
}
func (a *App) action(op string, p Payload) any {
	if op == "cancel" {
		a.exec(`UPDATE jobs SET cancel=1,
        due=CASE WHEN phase='waiting' THEN NULL ELSE 0 END,
        body=CASE WHEN phase='waiting' THEN json_set(body,'$.Active',json('false'),'$.Status','canceled') ELSE body END,
        phase=CASE WHEN phase='waiting' THEN 'canceled' ELSE phase END WHERE id=? AND due IS NOT NULL`, p.ID)
		return a.syncProgress()
	}
	kick := false
	defer func() {
		if kick {
			a.kick()
		}
	}()
	if op == "clear" {
		defer a.lock("worker")()
		defer a.lock("reconcile")()
		if !p.Confirm {
			fail("confirm")
		}
		rows, err := a.db.Query(`DELETE FROM jobs WHERE batch='' AND due IS NULL AND json_extract(body,'$.Status') IN ('succeeded','canceled') AND NOT EXISTS (SELECT 1 FROM json_each(body,'$.Artifacts') WHERE json_extract(value,'$.State') NOT IN ('synced','written','partial')) RETURNING body`)
		check(err, "storage")
		defer rows.Close()
		for rows.Next() {
			var body string
			check(rows.Scan(&body), "storage")
			cleared := decode(body)
			for _, x := range cleared.Artifacts {
				os.Remove(a.cache(cleared.ID, x.ID))
			}
			os.Remove(a.input(cleared))
		}
		check(rows.Err(), "storage")
		return true
	}
	defer a.lock(lockKey("job", p.ID))()
	j := a.get(p.ID)
	if j.Batch != "" && op == "retry" {
		fail("batch_retry")
	}
	if j.Server != a.cfg.URL {
		fail("server_changed")
	}
	switch op {
	case "retry":
		if j.Active {
			fail("busy")
		}
		if j.Status == "failed" {
			j.Status = "retrying"
		} else if j.RemoteID == "" && (j.Problem == "limit" || j.Problem == "http_413" || j.Problem == "http_422") {
			j.Status = "pending"
			j.Limit = a.capabilities().Max_upload_mb << 20
		} else if j.Problem == "" || j.Problem == "empty" {
			fail("input")
		}
		j.Active = true
		j.Problem = ""
		a.save(j, 0)
		a.exec("UPDATE jobs SET cancel=0 WHERE id=?", j.ID)
		kick = true
		return true
	case "replace", "resync":
		defer a.lock("submit")()
		var other int
		check(a.db.QueryRow("SELECT count(*) FROM jobs WHERE file=? AND id<>? AND due IS NOT NULL", j.File, j.ID).Scan(&other), "storage")
		if other > 0 {
			fail("busy")
		}
		if j.Cancel {
			fail("input")
		}
		for i := range j.Artifacts {
			x := &j.Artifacts[i]
			if x.ID != p.Source || x.Partial {
				continue
			}
			if op == "replace" && (!p.Confirm || x.State != "conflict" || x.Existing != p.Hash) {
				fail("confirm")
			}
			x.Attempts = 0
			if !a.syncOne(&j, x, op == "replace") {
				fail("busy")
			}
			if x.State == "scanning" {
				j.Active = true
			}
			a.save(j, now()+5)
			return j
		}
	}
	fail("missing")
	return nil
}

// Resolve the visible page in one request, preserving historical tooltips.
func (a *App) sceneCodes(jobs []Job) {
	ids := make([]string, 0, len(jobs))
	for _, j := range jobs {
		if !slices.Contains(ids, j.Scene) {
			ids = append(ids, j.Scene)
		}
	}
	var out struct {
		FindScenes struct{ Scenes []struct{ ID, Code string } }
	}
	// Stash can be unavailable during startup. Keep the saved code in that case.
	defer func() {
		if err := recover(); err != nil && safe(err) != "stash" {
			panic(err)
		}
	}()
	a.gql(`query($ids:[ID!]){findScenes(ids:$ids,filter:{per_page:-1}){scenes{id code}}}`, M{"ids": ids}, &out)
	for i := range jobs {
		jobs[i].Code = ""
		for _, s := range out.FindScenes.Scenes {
			if s.ID == jobs[i].Scene {
				jobs[i].Code = strings.TrimSpace(s.Code)
				break
			}
		}
	}
}

func prepareInput(m Media, p Payload, j *Job) {
	if p.Mode == "translate" {
		j.Source = m.sub(p.Source, p.Hash)
		if j.Source.State == "invalid" {
			fail("subtitle")
		}
		if p.Options.Language == "" {
			fail("language")
		}
	} else {
		if len(m.Tracks) == 0 {
			fail("audio")
		}
		j.Track = -1
		for i, t := range m.Tracks {
			if p.Track == t.Index || p.Track < 0 && (i == 0 || t.Disposition.Default == 1) {
				j.Track = t.Index
			}
		}
		if j.Track < 0 {
			fail("audio")
		}
	}
	probe, err := os.CreateTemp(filepath.Dir(m.File.Path), ".wj-check-*")
	check(err, "directory_check_failed")
	probe.Close()
	check(os.Remove(probe.Name()), "directory_check_failed")
}
