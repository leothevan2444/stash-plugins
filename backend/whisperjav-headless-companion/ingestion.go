package main

import (
	"crypto/rand"
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
)

// The hook only touches an existing store. Never probe media or contact either service here.
func (a *App) recordScene(scene string) {
	n, err := strconv.ParseUint(scene, 10, 64)
	if err != nil || n == 0 {
		return
	}
	path := filepath.Join(a.dir, "companion.sqlite")
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_pragma=busy_timeout(500)"}
	db, err := sql.Open("sqlite", u.String())
	check(err, "storage")
	defer db.Close()
	var enabled bool
	check(db.QueryRow("SELECT EXISTS(SELECT 1 FROM kv WHERE k='config' AND json_extract(v,'$.Settings.GenerateOnCreate')=1)").Scan(&enabled), "storage")
	if !enabled {
		return
	}
	_, err = db.Exec(`INSERT OR IGNORE INTO kv(k,v) SELECT 'ingest:'||?,? WHERE EXISTS(
 SELECT 1 FROM kv WHERE k='config' AND json_extract(v,'$.Settings.GenerateOnCreate')=1)`, scene, scene)
	check(err, "storage")
}

// Coalesce imports while retaining the normal per-file exclusion and batch scheduling.
func (a *App) importScenes() {
	if !a.cfg.GenerateOnCreate || !a.timerEnabled() {
		return
	}
	release := a.tryLock("ingest")
	if release == nil {
		return
	}
	defer release()
	retry, _ := strconv.ParseInt(a.value("ingest_retry"), 10, 64)
	if retry > now() {
		return
	}
	defer func() {
		if err := recover(); err != nil {
			a.set("ingest_problem", safe(err))
			a.set("ingest_retry", strconv.FormatInt(now()+60, 10))
		}
	}()
	rows, err := a.db.Query("SELECT v FROM kv WHERE k GLOB 'ingest:*' ORDER BY rowid LIMIT 100")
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
	if len(ids) == 0 {
		return
	}
	items := a.snapshot(Scope{Selected: true, IDs: ids})
	o := a.cfg.Defaults
	if o.Format == "" {
		o.Format = "srt"
	}
	p := Payload{ID: rand.Text(), Mode: "generate", Options: o}
	a.schedule(p, true, items, ids)
	a.exec("DELETE FROM kv WHERE k IN ('ingest_problem','ingest_retry')")
}
