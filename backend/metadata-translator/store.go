package translator

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

type App struct {
	DB       *sql.DB
	Dir      string
	Host     Host
	Progress func(float64)
}

func Open(dir string, host Host) (*App, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "translations.sqlite")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	f.Close()
	if err = os.Chmod(path, 0600); err != nil {
		return nil, err
	}
	uri := (&url.URL{Scheme: "file", Path: path}).String()
	db, err := sql.Open("sqlite", uri+"?_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	var schemaVersion int
	if err = db.QueryRow("PRAGMA user_version").Scan(&schemaVersion); err != nil {
		db.Close()
		return nil, err
	}
	if schemaVersion != 0 && schemaVersion != 3 {
		db.Close()
		return nil, fail("unsupported_database", "Unsupported database version. Back up and migrate the database before using v0.7.0.")
	}
	a := &App{DB: db, Dir: dir, Host: host}
	if schemaVersion == 3 {
		return a, nil
	}
	err = a.transaction(context.Background(), func(tx *sql.Tx) error {
		_, e := tx.Exec(` CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sources(entity TEXT,field TEXT,hash TEXT,text TEXT NOT NULL,locale TEXT NOT NULL DEFAULT 'und',updated INTEGER,PRIMARY KEY(entity,field,hash));
 CREATE TABLE IF NOT EXISTS epochs(entity TEXT,field TEXT,hash TEXT,locale TEXT,generation INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(entity,field,hash,locale));
 CREATE TABLE IF NOT EXISTS translations(entity TEXT,field TEXT,hash TEXT,locale TEXT,text TEXT,unchanged INTEGER NOT NULL,provider TEXT,model TEXT,prompt_hash TEXT,updated INTEGER,PRIMARY KEY(entity,field,hash,locale));
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,state TEXT NOT NULL,locale TEXT NOT NULL,fields TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY,entity TEXT,field TEXT,hash TEXT,locale TEXT,generation INTEGER,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',retryable INTEGER NOT NULL DEFAULT 0,due INTEGER NOT NULL DEFAULT 0,owner TEXT NOT NULL DEFAULT '',UNIQUE(entity,field,hash,locale,generation));
 CREATE TABLE IF NOT EXISTS job_items(job TEXT REFERENCES jobs(id) ON DELETE CASCADE,item TEXT REFERENCES items(id),PRIMARY KEY(job,item));
 CREATE TABLE IF NOT EXISTS draft_scenes(job TEXT REFERENCES jobs(id) ON DELETE CASCADE,entity TEXT,PRIMARY KEY(job,entity));
 CREATE TABLE IF NOT EXISTS worker(id INTEGER PRIMARY KEY CHECK(id=1),token TEXT NOT NULL,job_id TEXT NOT NULL,expires INTEGER NOT NULL,phase TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS items_pending ON items(state,due);
 CREATE INDEX IF NOT EXISTS job_items_item ON job_items(item);
 CREATE INDEX IF NOT EXISTS jobs_created ON jobs(state,created);
CREATE TABLE IF NOT EXISTS library_plans(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,phase TEXT NOT NULL,upper_id TEXT NOT NULL,cursor TEXT NOT NULL DEFAULT '0',total INTEGER NOT NULL DEFAULT 0,checked INTEGER NOT NULL DEFAULT 0,enqueued INTEGER NOT NULL DEFAULT 0,missing_scenes INTEGER NOT NULL DEFAULT 0,missing_fields INTEGER NOT NULL DEFAULT 0,cached_fields INTEGER NOT NULL DEFAULT 0,active_fields INTEGER NOT NULL DEFAULT 0,empty_fields INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '');
 CREATE TABLE IF NOT EXISTS library_scenes(job TEXT REFERENCES library_plans(job) ON DELETE CASCADE,entity TEXT,checked INTEGER NOT NULL DEFAULT 0,enqueued INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(job,entity));
 CREATE INDEX IF NOT EXISTS library_scenes_check ON library_scenes(job,checked,length(entity),entity);
 CREATE INDEX IF NOT EXISTS library_scenes_enqueue ON library_scenes(job,enqueued,length(entity),entity);
 PRAGMA user_version=3;`)
		return e
	})
	if err != nil {
		db.Close()
		return nil, err
	}
	return a, nil
}
func (a *App) Close() { a.DB.Close() }
func (a *App) Config() (Config, error) {
	c := DefaultConfig()
	var raw string
	err := a.DB.QueryRow(`SELECT value FROM meta WHERE key='settings'`).Scan(&raw)
	if err == sql.ErrNoRows {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	err = json.Unmarshal([]byte(raw), &c)
	return c, err
}

type secret struct {
	Key string `json:"api_key"`
}

func (a *App) secret() string {
	b, e := os.ReadFile(filepath.Join(a.Dir, "secrets.json"))
	if e != nil {
		return ""
	}
	var s secret
	if json.Unmarshal(b, &s) == nil {
		return s.Key
	}
	return ""
}
func (a *App) Settings() (any, error) {
	c, err := a.Config()
	return map[string]any{"config": c, "key_configured": a.secret() != ""}, err
}
func (a *App) SaveSettings(raw json.RawMessage) (any, error) {
	var in struct {
		Config Config  `json:"config"`
		Key    *string `json:"api_key"`
	}
	if json.Unmarshal(raw, &in) != nil {
		return nil, fail("invalid_settings", "Invalid settings.")
	}
	if err := in.Config.Validate(); err != nil {
		return nil, err
	}
	if in.Key != nil {
		b, _ := json.Marshal(secret{Key: *in.Key})
		f, e := os.CreateTemp(a.Dir, ".secret-*")
		if e != nil {
			return nil, e
		}
		name := f.Name()
		defer os.Remove(name)
		if e = f.Chmod(0600); e == nil {
			_, e = f.Write(b)
		}
		if e == nil {
			e = f.Sync()
		}
		f.Close()
		if e != nil {
			return nil, e
		}
		if e = os.Rename(name, filepath.Join(a.Dir, "secrets.json")); e != nil {
			return nil, e
		}
	}
	b, _ := json.Marshal(in.Config)
	err := a.transaction(context.Background(), func(tx *sql.Tx) error {
		if _, e := tx.Exec(`INSERT INTO meta VALUES('settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, string(b)); e != nil {
			return e
		}
		if !in.Config.OnCreate {
			if _, e := tx.Exec("DELETE FROM meta WHERE key GLOB 'ingest:[0-9]*'"); e != nil {
				return e
			}
		}
		if !in.Config.TagOnCreate || len(in.Config.TagFields) == 0 {
			_, e := tx.Exec("DELETE FROM meta WHERE key GLOB 'ingest:tag:*'")
			return e
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return a.Settings()
}
func (a *App) transaction(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, e := a.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if e = fn(tx); e != nil {
		return e
	}
	return tx.Commit()
}
