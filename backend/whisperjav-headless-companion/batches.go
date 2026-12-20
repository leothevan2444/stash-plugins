package main

import (
	"database/sql"
	"encoding/json"
	"slices"
)

// Keep existing jobs intact, including in-flight uploads from older installations.
func (a *App) batchSchema() {
	a.exec(`CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,created INTEGER,server TEXT,body TEXT);
 CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,created INTEGER,plan TEXT,paused TEXT DEFAULT '',turn INTEGER DEFAULT 0);`)
	var exists bool
	check(a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('jobs') WHERE name='batch')").Scan(&exists), "storage")
	if !exists {
		tx, err := a.db.Begin()
		check(err, "storage")
		defer tx.Rollback()
		// Acquire the write lock before rechecking concurrent first-use migrations.
		_, err = tx.Exec("UPDATE jobs SET due=due WHERE 0")
		check(err, "storage")
		check(tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('jobs') WHERE name='batch')").Scan(&exists), "storage")
		if !exists {
			_, err = tx.Exec("ALTER TABLE jobs ADD COLUMN batch TEXT DEFAULT ''; ALTER TABLE jobs ADD COLUMN phase TEXT DEFAULT ''")
			check(err, "storage")
		}
		check(tx.Commit(), "storage")
	}
	a.exec(`CREATE INDEX IF NOT EXISTS members ON jobs(batch,phase);
 CREATE INDEX IF NOT EXISTS phase_jobs ON jobs(phase);
 CREATE INDEX IF NOT EXISTS scene_jobs ON jobs(scene);
 CREATE INDEX IF NOT EXISTS runnable ON jobs(due) WHERE due IS NOT NULL AND phase!='waiting';`)
}

func phase(j Job) string {
	if j.Batch == "" {
		return ""
	}
	if j.Active {
		return "active"
	}
	if j.Status == "skipped" || j.Status == "canceled" {
		return j.Status
	}
	if j.Cancel {
		return "canceled"
	}
	if j.Problem != "" || j.Status != "succeeded" || len(j.Artifacts) == 0 {
		return "failed"
	}
	for _, x := range j.Artifacts {
		if x.State != "synced" && x.State != "written" {
			return "failed"
		}
	}
	return "ready"
}

type Summary struct {
	ID, Status, Problem, Mode string
	Created                   int64
	Total, Done               int
	Counts                    map[string]int
	Group, Active             bool
}

func (a *App) summary(id string) Summary {
	b := Summary{ID: id, Group: true, Counts: map[string]int{}}
	check(a.db.QueryRow("SELECT created,paused,json_extract(plan,'$.Mode') FROM batches WHERE id=?", id).Scan(&b.Created, &b.Problem, &b.Mode), "missing")
	rows, e := a.db.Query("SELECT phase,count(*) FROM jobs WHERE batch=? GROUP BY phase", id)
	check(e, "storage")
	defer rows.Close()
	for rows.Next() {
		var k string
		var n int
		check(rows.Scan(&k, &n), "storage")
		b.Counts[k] = n
		b.Total += n
	}
	check(rows.Err(), "storage")
	b.Done = b.Total - b.Counts["active"] - b.Counts["waiting"]
	b.Active = b.Done < b.Total
	switch {
	case b.Active && b.Problem == "canceling":
		b.Status = "canceling"
	case b.Active && b.Problem != "":
		b.Status = "paused"
	case b.Active:
		b.Status = "running"
	case b.Counts["failed"] > 0 && b.Counts["ready"] > 0:
		b.Status = "partial_failure"
	case b.Counts["failed"] > 0:
		b.Status = "failed"
	case b.Counts["canceled"] > 0:
		b.Status = "canceled"
	default:
		b.Status = "succeeded"
	}
	return b
}

func (a *App) overview(page int) M {
	var total, active int
	check(a.db.QueryRow(`SELECT (SELECT count(*) FROM batches)+count(*),EXISTS(SELECT 1 FROM jobs WHERE due IS NOT NULL) FROM jobs WHERE batch=''`).Scan(&total, &active), "storage")
	rows, e := a.db.Query(`SELECT id,body,cancel FROM (
 SELECT id,body,cancel,json_extract(body,'$.Created') created,rowid seq FROM jobs WHERE batch=''
 UNION ALL SELECT id,'',0,created,rowid FROM batches
 ) ORDER BY created DESC,seq DESC LIMIT 20 OFFSET ?`, max(0, page-1)*20)
	check(e, "storage")
	defer rows.Close()
	items := []any{}
	var singles []Job
	for rows.Next() {
		var id, body string
		var cancel bool
		check(rows.Scan(&id, &body, &cancel), "storage")
		if body == "" {
			items = append(items, id)
		} else {
			j := decode(body)
			j.Cancel = cancel
			items = append(items, len(singles))
			singles = append(singles, j)
		}
	}
	check(rows.Err(), "storage")
	rows.Close()
	if len(singles) > 0 {
		a.sceneCodes(singles)
	}
	for i, v := range items {
		if id, ok := v.(string); ok {
			items[i] = a.summary(id)
		} else {
			items[i] = singles[v.(int)]
		}
	}
	return M{"Items": items, "Total": total, "Active": active}
}

func (a *App) batchDetails(p Payload) M {
	b := a.summary(p.ID)
	rows, e := a.db.Query("SELECT body,cancel FROM jobs WHERE batch=? AND (?='' OR phase=?) ORDER BY rowid LIMIT 20 OFFSET ?", p.ID, p.State, p.State, max(0, p.Page-1)*20)
	check(e, "storage")
	defer rows.Close()
	items := []Job{}
	for rows.Next() {
		var body string
		var cancel bool
		check(rows.Scan(&body, &cancel), "storage")
		j := decode(body)
		j.Cancel = cancel
		items = append(items, j)
	}
	check(rows.Err(), "storage")
	rows.Close()
	if len(items) > 0 {
		a.sceneCodes(items)
	}
	return M{"Summary": b, "Active": b.Active, "Items": items}
}

func (a *App) batchAction(op string, p Payload) bool {
	if p.ID == "" {
		fail("input")
	}
	switch op {
	case "batch.pause":
		a.exec("UPDATE batches SET paused='manual' WHERE id=? AND paused=''", p.ID)
	case "batch.resume":
		a.exec("UPDATE batches SET paused='' WHERE id=? AND paused!='canceling'", p.ID)
	case "batch.cancel":
		if !p.Confirm {
			fail("confirm")
		}
		tx, e := a.db.Begin()
		check(e, "storage")
		defer tx.Rollback()
		_, e = tx.Exec("UPDATE batches SET paused='canceling' WHERE id=?", p.ID)
		check(e, "storage")
		_, e = tx.Exec(`UPDATE jobs SET phase='canceled',due=NULL,cancel=1,body=json_set(body,'$.Active',json('false'),'$.Status','canceled') WHERE batch=? AND phase='waiting'`, p.ID)
		check(e, "storage")
		_, e = tx.Exec("UPDATE jobs SET cancel=1,due=0 WHERE batch=? AND phase='active'", p.ID)
		check(e, "storage")
		check(tx.Commit(), "storage")
	case "batch.retry":
		a.retryBatch(p.ID)
	default:
		fail("input")
	}
	a.kick()
	return true
}

func (a *App) retryBatch(id string) {
	if a.summary(id).Active {
		fail("busy")
	}
	limit := a.capabilities().Max_upload_mb << 20
	defer a.lock("submit")()
	tx, e := a.db.Begin()
	check(e, "storage")
	defer tx.Rollback()
	_, e = tx.Exec("UPDATE batches SET paused='' WHERE id=?", id)
	check(e, "storage")
	rows, e := tx.Query(`SELECT body FROM jobs j WHERE batch=? AND phase='failed' AND NOT EXISTS(SELECT 1 FROM jobs x WHERE x.file=j.file AND x.due IS NOT NULL)`, id)
	check(e, "storage")
	var retry []Job
	for rows.Next() {
		var body string
		check(rows.Scan(&body), "storage")
		j := decode(body)
		if j.Server != a.cfg.URL {
			fail("server_changed")
		}
		if j.Status == "failed" {
			j.Status = "retrying"
		} else if j.RemoteID == "" && (j.Status != "uploading" || slices.Contains([]string{"limit", "http_413", "http_422"}, j.Problem)) {
			j.Status = "waiting"
			j.Limit = limit
		} else if j.Status == "succeeded" {
			found := false
			for i, x := range j.Artifacts {
				if x.State == "error" || x.State == "conflict" {
					j.Artifacts[i].State = "pending"
					j.Artifacts[i].Attempts = 0
					j.Artifacts[i].Scan = ""
					found = true
				}
			}
			if !found {
				continue
			}
		}
		j.Active = true
		j.Problem = ""
		j.Failures = 0
		retry = append(retry, j)
	}
	check(rows.Err(), "storage")
	rows.Close()
	if len(retry) == 0 {
		fail("nothing")
	}
	for _, j := range retry {
		_, e = tx.Exec("UPDATE jobs SET body=?,phase='waiting',cancel=0,due=0 WHERE id=?", encode(j), j.ID)
		check(e, "storage")
	}
	check(tx.Commit(), "storage")
}

const batchWindow = 3

// Native workers handle new uploads and explicitly requested batch retries only.
func (a *App) batchLimit() int { return max(batchWindow, a.cfg.ExtractionConcurrency) }

func (a *App) nextJob(selected ...string) string {
	var id string
	if selected == nil {
		selected = []string{}
	}
	e := a.db.QueryRow(`SELECT id FROM jobs WHERE due IS NOT NULL AND phase!='waiting' AND due<=?
 AND coalesce(json_extract(body,'$.RemoteID'),'')=''
 AND id NOT IN (SELECT value FROM json_each(?))
 ORDER BY cancel DESC, batch!='',due,rowid LIMIT 1`, now(), encode(selected)).Scan(&id)
	if e == nil {
		return id
	}
	if e != sql.ErrNoRows {
		fail("storage")
	}
	e = a.db.QueryRow(`SELECT (SELECT id FROM jobs WHERE batch=b.id AND phase='waiting' ORDER BY rowid LIMIT 1)
 FROM batches b WHERE paused='' AND EXISTS(SELECT 1 FROM jobs WHERE batch=b.id AND phase='waiting')
 AND (SELECT count(*) FROM jobs WHERE phase='active')<?
 AND NOT EXISTS(SELECT 1 FROM jobs WHERE phase='active' AND json_extract(body,'$.Failures')>0)
 ORDER BY turn,b.rowid LIMIT 1`, a.batchLimit()).Scan(&id)
	if e != sql.ErrNoRows {
		check(e, "storage")
	}
	return id
}

func (a *App) admit(j Job) (Plan, bool) {
	var plan Plan
	tx, e := a.db.Begin()
	check(e, "storage")
	defer tx.Rollback()
	r, e := tx.Exec(`UPDATE jobs SET phase='active' WHERE id=? AND phase='waiting' AND EXISTS(SELECT 1 FROM batches WHERE id=? AND paused='')`, j.ID, j.Batch)
	check(e, "storage")
	if n, _ := r.RowsAffected(); n > 0 {
		_, e = tx.Exec("UPDATE batches SET turn=(SELECT max(turn)+1 FROM batches) WHERE id=?", j.Batch)
		check(e, "storage")
	} else {
		var active bool
		check(tx.QueryRow("SELECT phase='active' FROM jobs WHERE id=?", j.ID).Scan(&active), "storage")
		if !active {
			return plan, false
		}
	}
	var body string
	check(tx.QueryRow("SELECT plan FROM batches WHERE id=?", j.Batch).Scan(&body), "storage")
	check(json.Unmarshal([]byte(body), &plan), "storage")
	check(tx.Commit(), "storage")
	return plan, true
}

func (a *App) blockBatch(j Job) {
	if j.Batch == "" {
		return
	}
	if slices.Contains([]string{"http_401", "http_403", "server_changed", "space", "http_507"}, j.Problem) {
		a.exec("UPDATE batches SET paused=? WHERE id=? AND paused=''", j.Problem, j.Batch)
	}
}

// A persisted submission remains valid if the native task queue is temporarily unavailable.
func (a *App) kick() {
	defer func() {
		if e := recover(); e != nil && safe(e) != "stash" {
			panic(e)
		}
	}()
	a.dispatch()
}
