package translator

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"sync"
	"time"
)

type Submit struct {
	Type      string          `json:"entity_type"`
	IDs       []string        `json:"ids"`
	Filter    json.RawMessage `json:"filter"`
	Fields    []string        `json:"fields"`
	Locale    string          `json:"target_locale"`
	Force     bool            `json:"force"`
	Automatic bool            `json:"automatic"`
	Plan      string          `json:"plan_id"`
	Only      map[string]bool `json:"-"`
}

func (a *App) validateSubmit(in *Submit) error {
	if in.Type != "" && in.Type != "scene" && in.Type != "tag" {
		return fail("invalid_request", "Invalid entity type.")
	}
	in.IDs = uniqueIDs(in.IDs)
	l, e := Locale(in.Locale)
	if e != nil {
		return e
	}
	in.Locale = l
	if len(in.Fields) == 0 {
		c, err := a.Config()
		if err != nil {
			return err
		}
		in.Fields = c.Fields
		if in.Type == "tag" {
			in.Fields = c.TagFields
		} else if !in.Automatic {
			in.Fields = append(in.Fields, c.TagFields...)
		}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, f := range in.Fields {
		if !validField(f) || (in.Type == "tag" && !tagField(f)) {
			return fail("invalid_field", "Invalid translation field.")
		}
		if !seen[f] {
			out = append(out, f)
			seen[f] = true
		}
	}
	if len(out) == 0 {
		return fail("invalid_field", "Select translation fields first.")
	}
	in.Fields = out
	return nil
}
func (a *App) Preview(ctx context.Context, in Submit) (any, error) {
	if e := a.validateSubmit(&in); e != nil {
		return nil, e
	}
	var scenes []Scene
	var e error
	if in.Type == "tag" {
		scenes, e = a.tags(ctx, in.IDs, in.Filter, true)
	} else if scope, ok := a.Host.(interface {
		SceneScope(context.Context, []string, json.RawMessage) ([]Scene, error)
	}); ok {
		scenes, e = scope.SceneScope(ctx, in.IDs, in.Filter)
	} else {
		scenes, e = a.Host.Scenes(ctx, in.IDs, in.Filter)
	}
	if e != nil {
		return nil, e
	}
	if in.Type != "tag" {
		for i := range scenes {
			scenes[i].ID = "scene:" + scenes[i].ID
		}
	}
	token := id()
	fields, _ := json.Marshal(in.Fields)
	e = a.transaction(ctx, func(tx *sql.Tx) error {
		if _, e := tx.Exec(`INSERT INTO jobs VALUES(?,'draft',?,?,?,?)`, token, in.Locale, string(fields), now(), now()+600000); e != nil {
			return e
		}
		for _, s := range scenes {
			if _, e := tx.Exec(`INSERT OR IGNORE INTO draft_scenes VALUES(?,?)`, token, s.ID); e != nil {
				return e
			}
		}
		return nil
	})
	return map[string]any{"plan_id": token, "count": len(scenes), "target_locale": in.Locale, "fields": in.Fields}, e
}
func (a *App) Submit(ctx context.Context, in Submit) (any, error) {
	// Reconcile a cancelled old worker before accepting explicitly new work.
	a.Kick(ctx)
	if in.Automatic {
		c, e := a.Config()
		if e != nil {
			return nil, e
		}
		if !c.Auto {
			return nil, fail("auto_disabled", "On-demand translation is disabled.")
		}
		if c.BaseURL == "" || c.Model == "" {
			return nil, fail("not_configured", "Configure the API base URL and model in plugin settings.")
		}
		if in.Force || in.Plan != "" || len(in.Filter) > 0 || len(in.IDs) > 100 {
			return nil, fail("invalid_request", "Invalid on-demand scope.")
		}
	}
	if in.Plan == "" && in.Only == nil {
		in.IDs = append([]string(nil), in.IDs...)
		for i, v := range in.IDs {
			k, err := entityKey(in.Type, v)
			if err != nil {
				return nil, err
			}
			in.IDs[i] = k
		}
	}
	if in.Plan != "" {
		var library int
		if err := a.DB.QueryRow(`SELECT count(*) FROM library_plans WHERE job=?`, in.Plan).Scan(&library); err != nil {
			return nil, err
		}
		if library > 0 {
			return nil, fail("invalid_plan", "Confirm whole-library plans through their preview.")
		}
		var state, fields, locale string
		var expires int64
		e := a.DB.QueryRow(`SELECT state,fields,locale,expires FROM jobs WHERE id=?`, in.Plan).Scan(&state, &fields, &locale, &expires)
		if e != nil || state != "draft" || expires < now() {
			return nil, fail("expired_plan", "This preview expired. Preview the batch again.")
		}
		rows, e := a.DB.Query(`SELECT entity FROM draft_scenes WHERE job=? ORDER BY entity`, in.Plan)
		if e != nil {
			return nil, e
		}
		in.IDs = nil
		for rows.Next() {
			var v string
			rows.Scan(&v)
			in.IDs = append(in.IDs, v)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return nil, e
		}
		if len(in.IDs) == 0 {
			return nil, fail("empty_scope", "The preview contains no scenes.")
		}
		in.Locale = locale
		in.Type = kind(in.IDs[0])
		in.Force = false
		json.Unmarshal([]byte(fields), &in.Fields)
	}
	if e := a.validateSubmit(&in); e != nil {
		return nil, e
	}
	if len(in.IDs) == 0 {
		return nil, fail("empty_scope", "Select scenes or preview a filter first.")
	}
	cfg, e := a.Config()
	if e != nil {
		return nil, e
	}
	if cfg.Model == "" || cfg.BaseURL == "" {
		return nil, fail("not_configured", "Configure the translation service and model first.")
	}
	scenes := []Scene{}
	for start := 0; start < len(in.IDs); start += 200 {
		batch, err := a.metadata(ctx, in.IDs[start:min(start+200, len(in.IDs))], hasTags(in.Fields) && in.Only == nil && in.Type != "tag")
		if err != nil {
			return nil, err
		}
		scenes = append(scenes, batch...)
	}
	token := id()
	if in.Plan != "" {
		token = in.Plan
	}
	fields, _ := json.Marshal(in.Fields)
	e = a.transaction(ctx, func(tx *sql.Tx) error {
		if in.Plan != "" {
			r, e := tx.Exec(`UPDATE jobs SET state='queued',expires=0 WHERE id=? AND state='draft' AND expires>?`, token, now())
			if e != nil {
				return e
			}
			n, _ := r.RowsAffected()
			if n != 1 {
				return fail("expired_plan", "This preview was already submitted or expired.")
			}
		} else {
			if _, e := tx.Exec(`INSERT INTO jobs VALUES(?,'queued',?,?,?,0)`, token, in.Locale, string(fields), now()); e != nil {
				return e
			}
		}
		return a.enqueueMetadata(tx, token, in, scenes)
	})
	if e != nil {
		return nil, e
	}
	warning := a.Kick(ctx)
	rows, err := a.DB.Query(`SELECT i.entity,i.field,i.hash,i.locale FROM items i JOIN job_items ji ON ji.item=i.id WHERE ji.job=? AND i.state IN ('queued','running')`, token)
	if err != nil {
		return nil, err
	}
	pending := []Key{}
	for rows.Next() {
		var key Key
		if err = rows.Scan(&key.Entity, &key.Field, &key.Hash, &key.Locale); err != nil {
			rows.Close()
			return nil, err
		}
		pending = append(pending, key)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	return map[string]any{"job_id": token, "dispatch_error": warning, "pending_keys": pending}, nil
}

// enqueueMetadata shares cache/generation/deduplication rules across submissions.
func (a *App) enqueueMetadata(tx *sql.Tx, token string, in Submit, scenes []Scene) error {
	seen := map[string]bool{}
	for _, s := range scenes {
		for _, tag := range s.Tags {
			tag.ID = "tag:" + tag.ID
			scenes = append(scenes, tag)
		}
	}
	for _, s := range scenes {
		if seen[s.ID] {
			continue
		}
		seen[s.ID] = true
		force := in.Force && (!isTag(s.ID) || in.Type == "tag" || in.Only != nil)
		for _, f := range in.Fields {
			if tagField(f) != isTag(s.ID) {
				continue
			}
			if in.Only != nil && !in.Only[s.ID+":"+f] {
				continue
			}
			text := s.Text(f)
			if strings.TrimSpace(text) == "" {
				continue
			}
			hash := Hash(text)
			if _, e := tx.Exec(`INSERT INTO sources VALUES(?,?,?,?,'und',?) ON CONFLICT(entity,field,hash) DO UPDATE SET updated=excluded.updated`, s.ID, f, hash, text, now()); e != nil {
				return e
			}
			if _, e := tx.Exec(`INSERT OR IGNORE INTO epochs VALUES(?,?,?,?,0)`, s.ID, f, hash, in.Locale); e != nil {
				return e
			}
			var active int
			if err := tx.QueryRow(`SELECT count(*) FROM items i JOIN epochs e ON e.entity=i.entity AND e.field=i.field AND e.hash=i.hash AND e.locale=i.locale AND e.generation=i.generation WHERE i.entity=? AND i.field=? AND i.hash=? AND i.locale=? AND i.state IN ('queued','running')`, s.ID, f, hash, in.Locale).Scan(&active); err != nil {
				return err
			}
			// Repeated manual requests share work already queued or running.
			if force && active == 0 {
				if _, e := tx.Exec(`UPDATE epochs SET generation=generation+1 WHERE entity=? AND field=? AND hash=? AND locale=?`, s.ID, f, hash, in.Locale); e != nil {
					return e
				}
			}
			var generation int
			if e := tx.QueryRow(`SELECT generation FROM epochs WHERE entity=? AND field=? AND hash=? AND locale=?`, s.ID, f, hash, in.Locale).Scan(&generation); e != nil {
				return e
			}
			var cached int
			if !force {
				if e := tx.QueryRow(`SELECT count(*) FROM translations WHERE entity=? AND field=? AND hash=? AND locale IN (?,?)`, s.ID, f, hash, in.Locale, NeutralLocale(in.Locale)).Scan(&cached); e != nil {
					return e
				}
			}
			if cached > 0 {
				var completed string
				err := tx.QueryRow(`SELECT id FROM items WHERE entity=? AND field=? AND hash=? AND locale IN (?,?) AND state='succeeded' ORDER BY generation DESC LIMIT 1`, s.ID, f, hash, in.Locale, NeutralLocale(in.Locale)).Scan(&completed)
				if err == nil {
					if _, err = tx.Exec(`INSERT OR IGNORE INTO job_items VALUES(?,?)`, token, completed); err != nil {
						return err
					}
					continue
				}
				if err != sql.ErrNoRows {
					return err
				}
			}
			// A new submission gets a fresh generation for missing terminal fields.
			// The browser deduplicates automatic submissions within the current view.
			if !in.Force && cached == 0 {
				var previousState string
				err := tx.QueryRow(`SELECT state FROM items WHERE entity=? AND field=? AND hash=? AND locale=? AND generation=?`, s.ID, f, hash, in.Locale, generation).Scan(&previousState)
				if err != nil && err != sql.ErrNoRows {
					return err
				}
				if previousState == "failed" || previousState == "stale" || previousState == "cancelled" {
					if _, err := tx.Exec(`UPDATE epochs SET generation=generation+1 WHERE entity=? AND field=? AND hash=? AND locale=?`, s.ID, f, hash, in.Locale); err != nil {
						return err
					}
					generation++
				}
			}
			item := id()
			state := "queued"
			if cached > 0 {
				state = "succeeded"
			}
			if _, e := tx.Exec(`INSERT OR IGNORE INTO items(id,entity,field,hash,locale,generation,state) VALUES(?,?,?,?,?,?,?)`, item, s.ID, f, hash, in.Locale, generation, state); e != nil {
				return e
			}
			if e := tx.QueryRow(`SELECT id FROM items WHERE entity=? AND field=? AND hash=? AND locale=? AND generation=?`, s.ID, f, hash, in.Locale, generation).Scan(&item); e != nil {
				return e
			}
			if _, e := tx.Exec(`INSERT OR IGNORE INTO job_items VALUES(?,?)`, token, item); e != nil {
				return e
			}
		}
	}
	return nil
}

// Kick reserves dispatch in SQLite before asking Stash to schedule a worker.
// The lease covers process boundaries; Stash job descriptions disambiguate reused IDs.
func (a *App) settleJobs() error {
	_, err := a.DB.Exec(`UPDATE jobs SET state=CASE
 WHEN EXISTS(SELECT 1 FROM job_items ji JOIN items i ON i.id=ji.item WHERE ji.job=jobs.id AND i.state IN ('failed','stale')) THEN 'failed'
 WHEN EXISTS(SELECT 1 FROM job_items ji JOIN items i ON i.id=ji.item WHERE ji.job=jobs.id AND i.state='cancelled') THEN 'cancelled'
 ELSE 'succeeded' END WHERE state='queued' AND NOT EXISTS(SELECT 1 FROM job_items ji JOIN items i ON i.id=ji.item WHERE ji.job=jobs.id AND i.state IN ('queued','running'))`)
	return err
}

func (a *App) Kick(ctx context.Context) string {
	if err := a.settleJobs(); err != nil {
		return "Cannot reconcile translation tasks."
	}
	cfg, e := a.Config()
	if e != nil {
		return "Cannot read settings."
	}
	var token, job, phase string
	var expiry int64
	interrupted := false
	e = a.DB.QueryRow(`SELECT token,job_id,expires,phase FROM worker WHERE id=1`).Scan(&token, &job, &expiry, &phase)
	if e == nil {
		status, description, err := a.Host.Job(ctx, job)
		if job != "" && err != nil {
			return "Cannot check the Stash worker queue."
		}
		// Recognize already queued tasks created before the display-name change.
		ours := description == "Metadata Translator "+token || description == "Running plugin task: Metadata Translator "+token
		interrupted = ours && (status == "FINISHED" || status == "FAILED")
		if ours && (status == "READY" || status == "RUNNING" || status == "STOPPING") && (phase != "running" || expiry > now()) {
			return ""
		}
		if ours && status == "CANCELLED" {
			err := a.transaction(ctx, func(tx *sql.Tx) error {
				_, e := tx.Exec(`UPDATE jobs SET state='cancelled' WHERE state IN ('queued','preparing')`)
				if e != nil {
					return e
				}
				if _, e = tx.Exec(`UPDATE library_plans SET phase='cancelled' WHERE phase IN ('enumerating','checking','enqueuing')`); e != nil {
					return e
				}
				if _, e = tx.Exec(`UPDATE items SET state='cancelled',owner='' WHERE state IN ('queued','running')`); e != nil {
					return e
				}
				_, e = tx.Exec(`DELETE FROM worker WHERE token=?`, token)
				return e
			})
			if err != nil {
				return "Cannot reconcile cancelled translation work."
			}
		} else if expiry > now() && !ours && status != "MISSING" && job == "" {
			return ""
		} else if expiry > now() && job == "" {
			return ""
		}
		if phase == "running" && expiry > now() && ours && status == "RUNNING" {
			return ""
		}
	}
	observed := token
	if interrupted {
		if err := a.recordInterruption(ctx, observed); err != nil {
			return "Cannot record interrupted worker recovery."
		}
	}
	token = id()
	e = a.transaction(ctx, func(tx *sql.Tx) error {
		// Retry interrupted requests against the same persisted attempt budget.
		if _, e := tx.Exec(`UPDATE items SET state=CASE WHEN attempts>=? THEN 'failed' ELSE 'queued' END,error='interrupted: The previous request may have been billed.',retryable=1,owner='' WHERE state='running' AND owner IN (SELECT token FROM worker WHERE expires<=? OR token=?)`, cfg.Retries+1, now(), observed); e != nil {
			return e
		}
		var pending int
		if e := tx.QueryRow(`SELECT (SELECT count(*) FROM items i WHERE state='queued' AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued')) + (SELECT count(*) FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.phase IN ('enumerating','checking','enqueuing') AND (j.state='preparing' OR (j.state='draft' AND j.expires>?)))`, now()).Scan(&pending); e != nil {
			return e
		}
		if pending == 0 && (cfg.OnCreate || cfg.TagOnCreate) && cfg.Model != "" && cfg.BaseURL != "" {
			if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM meta WHERE key GLOB 'ingest:*')").Scan(&pending); err != nil {
				return err
			}
		}
		if pending == 0 {
			_, err := tx.Exec(`DELETE FROM worker WHERE token=?`, observed)
			return err
		}
		if err := a.guardRecovery(tx); err != nil {
			return err
		}
		r, e := tx.Exec(`INSERT INTO worker VALUES(1,?,'',?,'scheduled') ON CONFLICT(id) DO UPDATE SET token=excluded.token,job_id='',expires=excluded.expires,phase='scheduled' WHERE worker.expires<=? OR worker.token=?`, token, now()+120000, now(), observed)
		if e != nil {
			return e
		}
		n, _ := r.RowsAffected()
		if n == 0 {
			token = ""
		}
		return nil
	})
	if e != nil {
		if e == errRecoveryPaused {
			return recoveryPausedMessage
		}
		return "Cannot reserve the translation worker."
	}
	if token == "" {
		return ""
	}
	var actual string
	if a.DB.QueryRow(`SELECT token FROM worker WHERE id=1`).Scan(&actual) != nil || actual != token {
		return ""
	}
	jobID, e := a.Host.Schedule(ctx, token)
	if e != nil {
		a.DB.Exec(`DELETE FROM worker WHERE token=?`, token)
		return "Cannot schedule the translation worker; another plugin visit will retry."
	}
	_, e = a.DB.Exec(`UPDATE worker SET job_id=? WHERE token=?`, jobID, token)
	if e != nil {
		return "Cannot record the scheduled worker."
	}
	return ""
}

type work struct {
	ID         string
	Key        Key
	Generation int
	Attempts   int
}

func (a *App) claim(ctx context.Context, token string) ([]work, error) {
	out := []work{}
	e := a.transaction(ctx, func(tx *sql.Tx) error {
		var entity, locale string
		err := tx.QueryRow(`SELECT entity,locale FROM items i WHERE state='queued' AND due<=? AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued') ORDER BY (SELECT min(created) FROM jobs j JOIN job_items ji ON ji.job=j.id WHERE ji.item=i.id) LIMIT 1`, now()).Scan(&entity, &locale)
		if err == sql.ErrNoRows {
			return nil
		}
		if err != nil {
			return err
		}
		// Combine first-attempt tag fields for one locale. Retried fields run
		// alone so a malformed or overlong response cannot poison other items.
		rows, e := tx.Query(`SELECT i.id,i.entity,i.field,i.hash,i.generation,i.attempts,length(CAST(s.text AS BLOB))
 FROM items i JOIN sources s ON s.entity=i.entity AND s.field=i.field AND s.hash=i.hash
 WHERE (i.entity=? OR (? AND i.entity LIKE 'tag:%' AND i.attempts=0))
 AND i.locale=? AND i.state='queued' AND i.due<=?
 AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued')
 ORDER BY i.entity!=?, i.attempts DESC,i.rowid LIMIT 30`, entity, isTag(entity), locale, now(), entity)
		if e != nil {
			return e
		}
		size := 0
		for rows.Next() {
			v := work{Key: Key{Locale: locale}}
			var n int
			if e = rows.Scan(&v.ID, &v.Key.Entity, &v.Key.Field, &v.Key.Hash, &v.Generation, &v.Attempts, &n); e != nil {
				rows.Close()
				return e
			}
			if isTag(entity) && len(out) > 0 && (size+n > 12000 || v.Attempts > 0 || out[0].Attempts > 0) {
				break
			}
			size += n
			out = append(out, v)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return e
		}
		for _, v := range out {
			if _, e := tx.Exec(`UPDATE items SET state='running',owner=? WHERE id=? AND state='queued'`, token, v.ID); e != nil {
				return e
			}
		}
		return nil
	})
	return out, e
}
func (a *App) finish(ctx context.Context, w work, token string, c Config, text string, result FieldResult) error {
	return a.transaction(ctx, func(tx *sql.Tx) error {
		var generation int
		var active int
		if e := tx.QueryRow(`SELECT generation FROM epochs WHERE entity=? AND field=? AND hash=? AND locale=?`, w.Key.Entity, w.Key.Field, w.Key.Hash, w.Key.Locale).Scan(&generation); e != nil {
			return e
		}
		if e := tx.QueryRow(`SELECT count(*) FROM items i WHERE id=? AND owner=? AND state='running' AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued')`, w.ID, token).Scan(&active); e != nil {
			return e
		}
		if generation != w.Generation || active == 0 {
			_, e := tx.Exec(`UPDATE items SET state='cancelled',owner='' WHERE id=? AND owner=?`, w.ID, token)
			return e
		}
		if result.Err != nil {
			message, retry := publicError(result.Err)
			state := "failed"
			if retry && w.Attempts < c.Retries+1 {
				state = "queued"
			}
			delay := int64(1000 * (1 << min(w.Attempts, 4)))
			_, e := tx.Exec(`UPDATE items SET state=?,error=?,retryable=?,due=?,owner='' WHERE id=? AND owner=?`, state, message, retry, now()+delay, w.ID, token)
			return e
		}
		if _, e := tx.Exec(`UPDATE sources SET locale=?,updated=? WHERE entity=? AND field=? AND hash=?`, result.Locale, now(), w.Key.Entity, w.Key.Field, w.Key.Hash); e != nil {
			return e
		}
		saved := result.Text
		if result.Unchanged {
			saved = ""
		}
		if _, e := tx.Exec(`INSERT INTO translations VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entity,field,hash,locale) DO UPDATE SET text=excluded.text,unchanged=excluded.unchanged,provider=excluded.provider,model=excluded.model,prompt_hash=excluded.prompt_hash,updated=excluded.updated`, w.Key.Entity, w.Key.Field, w.Key.Hash, w.Key.Locale, saved, result.Unchanged, c.BaseURL, c.Model, Hash(promptFor(isTag(w.Key.Entity))+c.Prompt), now()); e != nil {
			return e
		}
		_, e := tx.Exec(`UPDATE items SET state='succeeded',error='',owner='' WHERE id=? AND owner=?`, w.ID, token)
		return e
	})
}
func (a *App) translate(ctx context.Context, token string, c Config, items []work) error {
	if len(items) == 0 {
		return nil
	}
	scenes, e := a.sourcesFor(ctx, items)
	if e != nil {
		for _, w := range items {
			w.Attempts++
			a.DB.Exec(`UPDATE items SET attempts=attempts+1 WHERE id=?`, w.ID)
			if err := a.finish(ctx, w, token, c, "", FieldResult{Err: &Fault{Code: "stash_unavailable", Message: "Cannot load source metadata.", Retryable: true}}); err != nil {
				return err
			}
		}
		return nil
	}
	texts := map[string]string{}
	valid := []work{}
	for _, w := range items {
		if scenes[w.Key.Entity].ID == "" || Hash(scenes[w.Key.Entity].Text(w.Key.Field)) != w.Key.Hash {
			if _, e := a.DB.Exec(`UPDATE items SET state='stale',error='Source metadata changed; submit its current version.',owner='' WHERE id=? AND owner=?`, w.ID, token); e != nil {
				return e
			}
			continue
		}
		var active int
		a.DB.QueryRow(`SELECT count(*) FROM items WHERE id=? AND state='running' AND owner=?`, w.ID, token).Scan(&active)
		if active == 0 {
			continue
		}
		w.Attempts++
		if _, e := a.DB.Exec(`UPDATE items SET attempts=attempts+1 WHERE id=? AND owner=?`, w.ID, token); e != nil {
			return e
		}
		texts[w.modelField(len(valid))] = scenes[w.Key.Entity].Text(w.Key.Field)
		valid = append(valid, w)
	}
	if len(valid) == 0 {
		return nil
	}
	results, e := callModel(ctx, c, a.secret(), valid[0].Key.Locale, texts)
	// Fetch source again before accepting a provider result. A failed recheck is retried.
	current, recheck := a.sourcesFor(ctx, valid)
	for i, w := range valid {
		field := w.modelField(i)
		result := results[field]
		if e != nil {
			result = FieldResult{Err: e}
		}
		if recheck != nil {
			result = FieldResult{Err: &Fault{Code: "stash_unavailable", Message: "Cannot verify source metadata after translation.", Retryable: true}}
		} else if current[w.Key.Entity].ID == "" || Hash(current[w.Key.Entity].Text(w.Key.Field)) != w.Key.Hash {
			if _, err := a.DB.Exec(`UPDATE items SET state='stale',error='Source changed during translation.',owner='' WHERE id=? AND owner=?`, w.ID, token); err != nil {
				return err
			}
			continue
		}
		if err := a.finish(ctx, w, token, c, texts[field], result); err != nil {
			return err
		}
	}
	return nil
}
func (a *App) Worker(ctx context.Context, token string) (any, error) {
	c, e := a.Config()
	if e != nil {
		return nil, e
	}
	r, e := a.DB.Exec(`UPDATE worker SET phase='running',expires=? WHERE token=? AND phase='scheduled'`, now()+int64(c.Timeout+60)*1000, token)
	if e != nil {
		return nil, e
	}
	n, _ := r.RowsAffected()
	if n == 0 {
		return map[string]bool{"skipped": true}, nil
	}
	heartbeatCtx, stop := context.WithCancel(ctx)
	defer stop()
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-heartbeatCtx.Done():
				return
			case <-ticker.C:
				a.DB.Exec(`UPDATE worker SET expires=? WHERE token=?`, now()+int64(c.Timeout+60)*1000, token)
			}
		}
	}()
	if err := a.importNewScenes(ctx, c); err != nil {
		return nil, err
	}
	initialPending := a.pendingFields()
	var progressMu sync.Mutex
	// Individual completions must notify the native queue even while another
	// scene in the same parallel group is still running. Never call inside a transaction.
	pulse := func() {
		progressMu.Lock()
		defer progressMu.Unlock()
		if a.Progress != nil {
			a.Progress(max(0, min(1, 1-float64(a.pendingFields())/float64(max(initialPending, 1)))))
		}
	}
	if a.Progress != nil {
		a.Progress(0)
	}
	defer func() {
		if a.Progress != nil {
			a.Progress(1)
		}
	}()
	start := time.Now()
	started := 0
	for step := 0; step < 5 && time.Since(start) < 30*time.Second; step++ {
		worked, err := a.libraryStep(ctx)
		if err != nil {
			return nil, err
		}
		if !worked {
			break
		}
		pulse()
	}
	// Use the same configuration snapshot for concurrency and the five-group budget.
	batchLimit := c.Concurrency * 5
	for started < batchLimit && time.Since(start) < 30*time.Second {
		enabled, err := a.Host.Enabled(ctx)
		if err != nil || !enabled {
			break
		}
		group := [][]work{}
		for i := 0; i < c.Concurrency && started < batchLimit; i++ {
			items, err := a.claim(ctx, token)
			if err != nil {
				return nil, err
			}
			if len(items) == 0 {
				break
			}
			group = append(group, items)
			started++
		}
		if len(group) == 0 {
			var count int
			a.DB.QueryRow(`SELECT count(*) FROM items i WHERE state='queued' AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued')`).Scan(&count)
			if count == 0 {
				break
			}
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Second):
			}
			continue
		}
		pulse()
		var wg sync.WaitGroup
		errs := make(chan error, len(group))
		for _, items := range group {
			wg.Add(1)
			go func(v []work) {
				defer wg.Done()
				defer pulse()
				errs <- a.translate(ctx, token, c, v)
			}(items)
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			if err != nil {
				return nil, err
			}
		}
	}
	stop()
	e = a.transaction(ctx, func(tx *sql.Tx) error {
		var active int
		if err := tx.QueryRow(`SELECT count(*) FROM worker WHERE token=?`, token).Scan(&active); err != nil {
			return err
		}
		if active > 0 {
			if _, err := tx.Exec(`DELETE FROM meta WHERE key IN ('worker_interruptions','worker_interruption_token')`); err != nil {
				return err
			}
		}
		_, err := tx.Exec(`DELETE FROM worker WHERE token=?`, token)
		return err
	})
	if e != nil {
		return nil, e
	}
	warning := a.Kick(ctx)
	return map[string]any{"processed_scenes": started, "dispatch_error": warning}, nil
}
func (a *App) Jobs(ctx context.Context, p PageOptions) (any, error) {
	warning := a.Kick(ctx)
	var totalJobs, pendingJobs int
	if err := a.DB.QueryRow(`SELECT count(*),coalesce(sum(CASE WHEN state IN ('queued','preparing') THEN 1 ELSE 0 END),0) FROM jobs WHERE state!='draft'`).Scan(&totalJobs, &pendingJobs); err != nil {
		return nil, err
	}
	rows, e := a.DB.Query(`SELECT j.id,j.state,j.locale,j.created,j.fields,count(i.id),sum(CASE WHEN i.state='succeeded' THEN 1 ELSE 0 END),sum(CASE WHEN i.state IN ('failed','stale') THEN 1 ELSE 0 END),sum(CASE WHEN i.state IN ('queued','running') THEN 1 ELSE 0 END),sum(CASE WHEN i.state='running' THEN 1 ELSE 0 END) FROM jobs j LEFT JOIN job_items ji ON ji.job=j.id LEFT JOIN items i ON i.id=ji.item WHERE j.state!='draft' GROUP BY j.id ORDER BY j.created DESC,j.id LIMIT ? OFFSET ?`, p.Size, (p.Page-1)*p.Size)
	if e != nil {
		return nil, e
	}
	out := []map[string]any{}
	for rows.Next() {
		var id, state, locale, fields string
		var created int64
		var total, done, failed, pending, running int
		if e = rows.Scan(&id, &state, &locale, &created, &fields, &total, &done, &failed, &pending, &running); e != nil {
			rows.Close()
			return nil, e
		}
		if state == "queued" && running > 0 {
			state = "running"
		}
		if state == "queued" && pending == 0 {
			state = "succeeded"
			if failed > 0 {
				state = "failed"
			}
		}
		var selected []string
		json.Unmarshal([]byte(fields), &selected)
		out = append(out, map[string]any{"fields": selected, "id": id, "state": state, "target_locale": locale, "created": created, "total": total, "done": done, "failed": failed, "pending": pending})
	}
	e = rows.Err()
	rows.Close()
	for _, job := range out {
		if summary, err := a.libraryStatus(job["id"].(string)); err == nil {
			job["library"] = summary
		}
	}
	result := paged(out, totalJobs, p).(map[string]any)
	result["pending_jobs"] = pendingJobs
	result["recovery_paused"] = warning == recoveryPausedMessage
	return result, e
}
func (a *App) Cancel(ctx context.Context, job string) (any, error) {
	e := a.transaction(ctx, func(tx *sql.Tx) error {
		if _, e := tx.Exec(`UPDATE jobs SET state='cancelled' WHERE id=?`, job); e != nil {
			return e
		}
		if _, e := tx.Exec(`UPDATE library_plans SET phase='cancelled' WHERE job=? AND phase!='done'`, job); e != nil {
			return e
		}
		if _, e := tx.Exec(`DELETE FROM library_scenes WHERE job=?`, job); e != nil {
			return e
		}
		_, e := tx.Exec(`UPDATE items SET state='cancelled',owner='' WHERE state IN ('queued','running') AND NOT EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=items.id AND j.state IN ('queued','preparing'))`)
		return e
	})
	return map[string]bool{"cancelled": e == nil}, e
}
func (a *App) Retry(ctx context.Context, job string) (any, error) {
	var locale, fields string
	if e := a.DB.QueryRow(`SELECT locale,fields FROM jobs WHERE id=?`, job).Scan(&locale, &fields); e != nil {
		return nil, fail("missing_job", "Task not found.")
	}
	rows, e := a.DB.Query(`SELECT DISTINCT entity,field FROM items i JOIN job_items ji ON ji.item=i.id WHERE ji.job=? AND i.state IN ('failed','stale','cancelled')`, job)
	if e != nil {
		return nil, e
	}
	ids := []string{}
	only := map[string]bool{}
	for rows.Next() {
		var v, f string
		if e = rows.Scan(&v, &f); e != nil {
			rows.Close()
			return nil, e
		}
		ids = append(ids, v)
		only[v+":"+f] = true
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return nil, e
	}
	if len(ids) == 0 {
		return nil, fail("nothing_to_retry", "There are no failed fields to retry.")
	}
	// Retry only failed fields; successful fields remain cached even when another field failed.
	var f []string
	json.Unmarshal([]byte(fields), &f)
	return a.Submit(ctx, Submit{IDs: ids, Fields: f, Locale: locale, Force: true, Only: only})
}
func (a *App) JobItems(job string) (any, error) {
	rows, e := a.DB.Query(`SELECT i.entity,i.field,i.state,i.attempts,i.error,i.locale,i.hash FROM items i JOIN job_items ji ON ji.item=i.id WHERE ji.job=? ORDER BY i.entity,i.field`, job)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var entity, field, state, message, locale, hash string
		var attempts int
		if e = rows.Scan(&entity, &field, &state, &attempts, &message, &locale, &hash); e != nil {
			return nil, e
		}
		out = append(out, map[string]any{"entity_id": entity, "field": field, "state": state, "attempts": attempts, "error": message, "target_locale": locale, "source_hash": hash})
	}
	return out, rows.Err()
}

func (a *App) pendingFields() int {
	var count int
	_ = a.DB.QueryRow(`SELECT count(*) FROM items i WHERE state IN ('queued','running') AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON ji.job=j.id WHERE ji.item=i.id AND j.state='queued')`).Scan(&count)
	return count
}
