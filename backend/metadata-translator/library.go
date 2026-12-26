package translator

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

const libraryPageSize = 200

type libraryPager interface {
	LibraryMaxID(context.Context) (string, error)
	LibraryPage(context.Context, string, string, int) ([]Scene, error)
}

type LibraryPlan struct {
	Tags          int      `json:"total_tags"`
	MissingTags   int      `json:"missing_tags"`
	ID            string   `json:"plan_id"`
	Phase         string   `json:"phase"`
	Locale        string   `json:"target_locale"`
	Fields        []string `json:"fields"`
	Total         int      `json:"total_scenes"`
	Checked       int      `json:"checked_scenes"`
	Enqueued      int      `json:"enqueued_scenes"`
	MissingScenes int      `json:"missing_scenes"`
	Missing       int      `json:"missing_fields"`
	Cached        int      `json:"cached_fields"`
	Active        int      `json:"active_fields"`
	Empty         int      `json:"empty_fields"`
	Error         string   `json:"error"`
}

func (a *App) libraryStatus(id string) (LibraryPlan, error) {
	p := LibraryPlan{ID: id}
	var fields string
	err := a.DB.QueryRow(`SELECT p.phase,j.locale,j.fields,p.total,p.checked,p.enqueued,p.missing_scenes,p.missing_fields,p.cached_fields,p.active_fields,p.empty_fields,p.error FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.job=?`, id).Scan(&p.Phase, &p.Locale, &fields, &p.Total, &p.Checked, &p.Enqueued, &p.MissingScenes, &p.Missing, &p.Cached, &p.Active, &p.Empty, &p.Error)
	if err != nil {
		return p, fail("missing_plan", "Whole-library preview not found.")
	}
	json.Unmarshal([]byte(fields), &p.Fields)
	if hasTags(p.Fields) {
		err = a.DB.QueryRow("SELECT count(*),count(CASE WHEN checked=2 THEN 1 END) FROM library_scenes WHERE job=? AND entity LIKE 'tag:%'", id).Scan(&p.Tags, &p.MissingTags)
		if err != nil {
			return p, err
		}
	}
	return p, nil
}

func (a *App) LibraryBegin(ctx context.Context, in Submit) (any, error) {
	a.Kick(ctx)
	// Expired unsubmitted plans carry no task history; reclaim their frozen ID sets.
	if _, err := a.DB.Exec(`DELETE FROM jobs WHERE state='draft' AND expires<? AND id IN(SELECT job FROM library_plans)`, now()); err != nil {
		return nil, err
	}
	if len(in.IDs) > 0 || len(in.Filter) > 0 || in.Force || in.Automatic || in.Plan != "" {
		return nil, fail("invalid_scope", "Whole-library previews cannot use a selection, filter or force mode.")
	}
	if err := a.validateSubmit(&in); err != nil {
		return nil, err
	}
	host, ok := a.Host.(libraryPager)
	if !ok {
		return nil, fail("unsupported_scope", "This host cannot enumerate the library safely.")
	}
	upper, err := host.LibraryMaxID(ctx)
	if err != nil {
		return nil, err
	}
	var tags []Scene
	if hasTags(in.Fields) {
		tags, err = a.tags(ctx, nil, nil, true)
		if err != nil {
			return nil, err
		}
	}
	id := id()
	fields, _ := json.Marshal(in.Fields)
	err = a.transaction(ctx, func(tx *sql.Tx) error {
		if _, e := tx.Exec(`INSERT INTO jobs VALUES(?,'draft',?,?,?,?)`, id, in.Locale, string(fields), now(), now()+600000); e != nil {
			return e
		}
		_, e := tx.Exec(`INSERT INTO library_plans(job,phase,upper_id) VALUES(?,'enumerating',?)`, id, upper)
		if e != nil {
			return e
		}
		for _, tag := range tags {
			if _, e := tx.Exec("INSERT INTO library_scenes(job,entity) VALUES(?,?)", id, tag.ID); e != nil {
				return e
			}
		}

		return e
	})
	if err != nil {
		return nil, err
	}
	warning := a.Kick(ctx)
	p, err := a.libraryStatus(id)
	return map[string]any{"plan": p, "dispatch_error": warning}, err
}

func (a *App) LibraryGet(ctx context.Context, id string) (any, error) {
	if _, err := a.DB.Exec(`UPDATE library_plans SET phase='expired' WHERE job=? AND phase IN ('enumerating','checking','ready') AND EXISTS(SELECT 1 FROM jobs WHERE id=job AND state='draft' AND expires<=?)`, id, now()); err != nil {
		return nil, err
	}
	a.Kick(ctx)
	return a.libraryStatus(id)
}

func (a *App) LibraryConfirm(ctx context.Context, id string) (any, error) {
	a.Kick(ctx)
	cfg, err := a.Config()
	if err != nil {
		return nil, err
	}
	if cfg.Model == "" || cfg.BaseURL == "" {
		return nil, fail("not_configured", "Configure the translation service and model first.")
	}
	err = a.transaction(ctx, func(tx *sql.Tx) error {
		var phase, state string
		var expires int64
		if e := tx.QueryRow(`SELECT p.phase,j.state,j.expires FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.job=?`, id).Scan(&phase, &state, &expires); e != nil {
			return fail("missing_plan", "Whole-library preview not found.")
		}
		if phase == "enqueuing" || phase == "done" {
			return nil
		}
		if phase != "ready" || state != "draft" || expires < now() {
			return fail("expired_plan", "This preview is not ready or has expired. Prepare a new preview.")
		}
		if _, e := tx.Exec(`UPDATE library_plans SET phase='enqueuing' WHERE job=?`, id); e != nil {
			return e
		}
		_, e := tx.Exec(`UPDATE jobs SET state='preparing',expires=0 WHERE id=?`, id)
		return e
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"job_id": id, "dispatch_error": a.Kick(ctx)}, nil
}

func (a *App) LibraryCancel(ctx context.Context, id string) (any, error) {
	err := a.transaction(ctx, func(tx *sql.Tx) error {
		var state string
		if e := tx.QueryRow(`SELECT state FROM jobs WHERE id=? AND EXISTS(SELECT 1 FROM library_plans WHERE job=jobs.id)`, id).Scan(&state); e != nil {
			return fail("missing_plan", "Whole-library preview not found.")
		}
		if state != "draft" {
			return fail("already_submitted", "This preview was confirmed. Cancel its task from task history.")
		}
		if _, e := tx.Exec(`UPDATE library_plans SET phase='cancelled' WHERE job=?`, id); e != nil {
			return e
		}
		_, e := tx.Exec(`DELETE FROM library_scenes WHERE job=?`, id)
		return e
	})
	return map[string]bool{"cancelled": err == nil}, err
}

// fieldCategory counts valid cache before active work. Unchanged-language markers
// are cache entries too. Terminal failures do not suppress an explicit new submission.
func fieldCategory(tx *sql.Tx, s Scene, f, locale string) (string, error) {
	if strings.TrimSpace(s.Text(f)) == "" {
		return "empty", nil
	}
	hash := Hash(s.Text(f))
	var n int
	if e := tx.QueryRow(`SELECT count(*) FROM translations WHERE entity=? AND field=? AND hash=? AND locale IN (?,?)`, s.ID, f, hash, locale, NeutralLocale(locale)).Scan(&n); e != nil {
		return "", e
	}
	if n > 0 {
		return "cached", nil
	}
	if e := tx.QueryRow(`SELECT count(*) FROM items i JOIN epochs e ON e.entity=i.entity AND e.field=i.field AND e.hash=i.hash AND e.locale=i.locale AND e.generation=i.generation WHERE i.entity=? AND i.field=? AND i.hash=? AND i.locale=? AND i.state IN ('queued','running')`, s.ID, f, hash, locale).Scan(&n); e != nil {
		return "", e
	}
	if n > 0 {
		return "active", nil
	}
	return "missing", nil
}

// libraryStep handles one bounded, checkpointed page under the existing worker
// lease. Preparation never creates provider work; enqueueing requires confirmation.
func (a *App) libraryStep(ctx context.Context) (bool, error) {
	var id, phase, upper, cursor, locale, fields string
	err := a.DB.QueryRow(`SELECT p.job,p.phase,p.upper_id,p.cursor,j.locale,j.fields FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.phase IN ('enumerating','checking','enqueuing') AND (j.state='preparing' OR (j.state='draft' AND j.expires>?)) ORDER BY j.created,p.job LIMIT 1`, now()).Scan(&id, &phase, &upper, &cursor, &locale, &fields)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var selected []string
	json.Unmarshal([]byte(fields), &selected)
	var scenes []Scene
	var ids []string
	if phase == "enumerating" {
		host, ok := a.Host.(libraryPager)
		if !ok {
			err = fail("unsupported_scope", "Whole-library enumeration is unavailable.")
		} else {
			scenes, err = host.LibraryPage(ctx, cursor, upper, libraryPageSize)
		}
	} else {
		column := "checked"
		if phase == "enqueuing" {
			column = "enqueued"
		}
		rows, e := a.DB.Query(`SELECT entity FROM library_scenes WHERE job=? AND `+column+`=0 ORDER BY length(entity),entity LIMIT ?`, id, libraryPageSize)
		if e != nil {
			return false, e
		}
		for rows.Next() {
			var v string
			if e = rows.Scan(&v); e != nil {
				rows.Close()
				return false, e
			}
			ids = append(ids, v)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return false, e
		}
		if len(ids) > 0 {
			scenes, err = a.metadata(ctx, ids, false)
		}
	}
	if err != nil {
		// Preserve the plan for inspection; recovery does not spin on a bad host query.
		message, _ := publicError(err)
		e := a.transaction(ctx, func(tx *sql.Tx) error {
			if _, e := tx.Exec(`UPDATE library_plans SET phase='failed',error=? WHERE job=? AND phase=?`, message, id, phase); e != nil {
				return e
			}
			if _, e := tx.Exec(`UPDATE jobs SET state='failed' WHERE id=? AND state='preparing'`, id); e != nil {
				return e
			}
			_, e := tx.Exec(`UPDATE items SET state='failed',error=?,owner='' WHERE state='queued' AND id IN(SELECT item FROM job_items WHERE job=?) AND NOT EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=items.id AND j.state IN ('queued','preparing'))`, message, id)
			return e
		})
		if e != nil {
			return false, e
		}
		return true, nil
	}
	err = a.transaction(ctx, func(tx *sql.Tx) error {
		var current string
		var expires int64
		var state string
		if e := tx.QueryRow(`SELECT p.phase,j.state,j.expires FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.job=?`, id).Scan(&current, &state, &expires); e != nil {
			return e
		}
		if current != phase || (state != "preparing" && (state != "draft" || expires < now())) {
			return nil
		}
		if phase == "enumerating" {
			for _, s := range scenes {
				if _, e := tx.Exec(`INSERT OR IGNORE INTO library_scenes(job,entity) VALUES(?,?)`, id, "scene:"+s.ID); e != nil {
					return e
				}
			}
			next := "enumerating"
			if len(scenes) < libraryPageSize {
				next = "checking"
			}
			if len(scenes) > 0 {
				cursor = scenes[len(scenes)-1].ID
			}
			if _, e := tx.Exec(`UPDATE jobs SET expires=? WHERE id=?`, now()+600000, id); e != nil {
				return e
			}
			_, e := tx.Exec(`UPDATE library_plans SET phase=?,cursor=?,total=(SELECT count(*) FROM library_scenes WHERE job=?) WHERE job=?`, next, cursor, id, id)
			return e
		}
		if phase == "checking" {
			counts := map[string]int{}
			missingScenes := 0
			missingTags := map[string]bool{}
			for _, s := range scenes {
				missing := false
				for _, f := range selected {
					if tagField(f) != isTag(s.ID) {
						continue
					}
					category, e := fieldCategory(tx, s, f, locale)
					if e != nil {
						return e
					}
					counts[category]++
					missing = missing || category == "missing"
				}
				if missing && isTag(s.ID) {
					missingTags[s.ID] = true
				} else if missing {
					missingScenes++
				}
			}
			for _, v := range ids {
				checked := 1
				if missingTags[v] {
					checked = 2
				}
				if _, e := tx.Exec(`UPDATE library_scenes SET checked=? WHERE job=? AND entity=?`, checked, id, v); e != nil {
					return e
				}
			}
			next := "checking"
			if len(ids) == 0 {
				next = "ready"
			}
			if _, e := tx.Exec(`UPDATE library_plans SET phase=?,checked=checked+?,missing_scenes=missing_scenes+?,missing_fields=missing_fields+?,cached_fields=cached_fields+?,active_fields=active_fields+?,empty_fields=empty_fields+? WHERE job=?`, next, len(ids), missingScenes, counts["missing"], counts["cached"], counts["active"], counts["empty"], id); e != nil {
				return e
			}
			// A ready preview stays confirmable for ten minutes after preparation finishes.
			_, e := tx.Exec(`UPDATE jobs SET expires=? WHERE id=?`, now()+600000, id)
			return e
		}
		only := map[string]bool{}
		for _, s := range scenes {
			for _, f := range selected {
				if tagField(f) != isTag(s.ID) {
					continue
				}
				category, e := fieldCategory(tx, s, f, locale)
				if e != nil {
					return e
				}
				if category == "missing" || category == "active" {
					only[s.ID+":"+f] = true
				}
			}
		}
		if e := a.enqueueMetadata(tx, id, Submit{Locale: locale, Fields: selected, Only: only}, scenes); e != nil {
			return e
		}
		for _, v := range ids {
			if _, e := tx.Exec(`UPDATE library_scenes SET enqueued=1 WHERE job=? AND entity=?`, id, v); e != nil {
				return e
			}
		}
		if len(ids) == 0 {
			if _, e := tx.Exec(`UPDATE jobs SET state='queued' WHERE id=? AND state='preparing'`, id); e != nil {
				return e
			}
			if _, e := tx.Exec(`UPDATE library_plans SET phase='done' WHERE job=?`, id); e != nil {
				return e
			}
			_, e := tx.Exec(`DELETE FROM library_scenes WHERE job=?`, id)
			return e
		}
		_, e := tx.Exec(`UPDATE library_plans SET enqueued=enqueued+? WHERE job=?`, len(ids), id)
		return e
	})
	return true, err
}
