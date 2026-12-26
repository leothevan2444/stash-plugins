package translator

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

func (a *App) Lookup(ctx context.Context, keys []Key) (any, error) {
	if len(keys) > 200 {
		return nil, fail("too_many_keys", "Query at most 200 fields at a time.")
	}
	out := []map[string]any{}
	work := map[string]map[string]int{}
	for _, k := range keys {
		if !k.valid() {
			return nil, fail("invalid_key", "Invalid metadata key.")
		}
		locale, e := Locale(k.Locale)
		if e != nil {
			return nil, e
		}
		k.Locale = locale
		entry := map[string]any{"key": k, "state": "missing"}
		var text, actual string
		var unchanged bool
		e = a.DB.QueryRow(`SELECT text,unchanged,locale FROM translations WHERE entity=? AND field=? AND hash=? AND locale IN (?,?) ORDER BY CASE WHEN locale=? THEN 0 ELSE 1 END LIMIT 1`, k.Entity, k.Field, k.Hash, k.Locale, NeutralLocale(k.Locale), k.Locale).Scan(&text, &unchanged, &actual)
		if e == nil {
			entry["state"] = "ready"
			entry["text"] = text
			entry["unchanged"] = unchanged
			entry["matched_locale"] = actual
		} else if e != sql.ErrNoRows {
			return nil, e
		}
		// Valid cached text and current-generation work are independent states.
		var workState, message string
		e = a.DB.QueryRow(`SELECT i.state,i.error FROM items i JOIN epochs e ON e.entity=i.entity AND e.field=i.field AND e.hash=i.hash AND e.locale=i.locale AND e.generation=i.generation WHERE i.entity=? AND i.field=? AND i.hash=? AND i.locale=? LIMIT 1`, k.Entity, k.Field, k.Hash, k.Locale).Scan(&workState, &message)
		if e == nil {
			entry["work_state"] = workState
			if entry["state"] != "ready" {
				entry["state"] = workState
			}
			if message != "" {
				entry["error"] = message
			}
		} else if e != sql.ErrNoRows {
			return nil, e
		}

		if _, ok := work[k.Entity]; !ok {
			var queued, running int
			err := a.DB.QueryRow(`SELECT count(CASE WHEN i.state='queued' THEN 1 END),count(CASE WHEN i.state='running' THEN 1 END) FROM items i JOIN epochs e ON e.entity=i.entity AND e.field=i.field AND e.hash=i.hash AND e.locale=i.locale AND e.generation=i.generation WHERE i.entity=? AND i.state IN ('queued','running')`, k.Entity).Scan(&queued, &running)
			if err != nil {
				return nil, err
			}
			work[k.Entity] = map[string]int{"queued": queued, "running": running}
		}
		entry["scene_work"] = work[k.Entity]
		out = append(out, entry)
	}
	a.Kick(ctx)
	return out, nil
}
func (a *App) Translations(p PageOptions) (any, error) {
	where := " WHERE 1=1"
	args := []any{}
	if p.Type == "tag" {
		where += " AND t.entity LIKE 'tag:%'"
	} else if p.Type == "scene" {
		where += " AND t.entity NOT LIKE 'tag:%'"
	}
	if p.Entity != "" {
		where += " AND t.entity IN (?,?)"
		args = append(args, "scene:"+p.Entity, "tag:"+p.Entity)
	}
	if p.Locale != "" {
		where += " AND t.locale=?"
		args = append(args, p.Locale)
	}
	if p.Query != "" {
		where += " AND (s.text LIKE ? OR t.text LIKE ? OR t.entity IN (?,?))"
		pattern := "%" + p.Query + "%"
		args = append(args, pattern, pattern, "scene:"+p.Query, "tag:"+p.Query)
	}
	from := " FROM translations t JOIN sources s ON s.entity=t.entity AND s.field=t.field AND s.hash=t.hash" + where
	var total int
	if err := a.DB.QueryRow("SELECT count(*)"+from, args...).Scan(&total); err != nil {
		return nil, err
	}
	args = append(args, p.Size, (p.Page-1)*p.Size)
	rows, e := a.DB.Query(`SELECT t.entity,t.field,t.hash,t.locale,t.text,t.unchanged,t.model,t.updated,s.text,s.locale`+from+` ORDER BY t.updated DESC,t.entity,t.field,t.locale LIMIT ? OFFSET ?`, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var entity, field, hash, locale, text, model, source, sourceLocale string
		var unchanged bool
		var updated int64
		if e = rows.Scan(&entity, &field, &hash, &locale, &text, &unchanged, &model, &updated, &source, &sourceLocale); e != nil {
			return nil, e
		}
		out = append(out, map[string]any{"key": Key{entity, field, hash, locale}, "original": source, "text": text, "unchanged": unchanged, "model": model, "updated": updated, "source_locale": sourceLocale})
	}
	return paged(out, total, p), rows.Err()
}
func (a *App) Delete(ctx context.Context, keys []Key) (any, error) {
	if len(keys) > 1000 {
		return nil, fail("too_many_keys", "Delete at most 1000 fields at a time.")
	}
	return a.deleteKeys(ctx, keys)
}
func (a *App) deleteKeys(ctx context.Context, keys []Key) (any, error) {
	e := a.transaction(ctx, func(tx *sql.Tx) error {
		for _, k := range keys {
			if !k.valid() {
				return fail("invalid_key", "Invalid translation key.")
			}
			l, e := Locale(k.Locale)
			if e != nil {
				return e
			}
			k.Locale = l
			if _, e = tx.Exec(`INSERT INTO epochs VALUES(?,?,?,?,1) ON CONFLICT(entity,field,hash,locale) DO UPDATE SET generation=generation+1`, k.Entity, k.Field, k.Hash, k.Locale); e != nil {
				return e
			}
			if _, e = tx.Exec(`DELETE FROM translations WHERE entity=? AND field=? AND hash=? AND locale=?`, k.Entity, k.Field, k.Hash, k.Locale); e != nil {
				return e
			}
			if _, e = tx.Exec(`UPDATE items SET state='cancelled',error='Translation was deleted.',owner='' WHERE entity=? AND field=? AND hash=? AND locale=? AND state IN ('queued','running')`, k.Entity, k.Field, k.Hash, k.Locale); e != nil {
				return e
			}
		}
		return nil
	})
	return map[string]any{"deleted": len(keys)}, e
}
func (a *App) CleanupPreview(ctx context.Context) (any, error) {
	rows, e := a.DB.Query(`SELECT DISTINCT entity FROM sources`)
	if e != nil {
		return nil, e
	}
	ids := []string{}
	for rows.Next() {
		var v string
		rows.Scan(&v)
		ids = append(ids, v)
	}
	rows.Close()
	current := map[string]Scene{}
	for start := 0; start < len(ids); start += 200 {
		scenes, e := a.metadata(ctx, ids[start:min(start+200, len(ids))], false)
		if e != nil {
			return nil, e
		}
		for _, s := range scenes {
			current[s.ID] = s
		}
	}
	rows, e = a.DB.Query(`SELECT entity,field,hash,locale FROM translations`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	keys := []Key{}
	for rows.Next() {
		var k Key
		if e = rows.Scan(&k.Entity, &k.Field, &k.Hash, &k.Locale); e != nil {
			return nil, e
		}
		scene, ok := current[k.Entity]
		if !ok || Hash(scene.Text(k.Field)) != k.Hash {
			keys = append(keys, k)
		}
	}
	token := id()
	raw, _ := json.Marshal(keys)
	_, e = a.DB.Exec(`INSERT INTO meta VALUES(?,?)`, "cleanup:"+token, string(raw))
	return map[string]any{"plan_id": token, "count": len(keys)}, e
}
func (a *App) Cleanup(ctx context.Context, token string) (any, error) {
	var raw string
	if a.DB.QueryRow(`SELECT value FROM meta WHERE key=?`, "cleanup:"+token).Scan(&raw) != nil {
		return nil, fail("missing_plan", "Preview cleanup before executing it.")
	}
	var keys []Key
	json.Unmarshal([]byte(raw), &keys)
	// Revalidate the preview: a source restored since preview must retain its translation.
	valid := []Key{}
	ids := []string{}
	seen := map[string]bool{}
	for _, k := range keys {
		if !seen[k.Entity] {
			ids = append(ids, k.Entity)
			seen[k.Entity] = true
		}
	}
	current := map[string]Scene{}
	for start := 0; start < len(ids); start += 200 {
		scenes, e := a.metadata(ctx, ids[start:min(start+200, len(ids))], false)
		if e != nil {
			return nil, e
		}
		for _, s := range scenes {
			current[s.ID] = s
		}
	}
	for _, k := range keys {
		s, ok := current[k.Entity]
		if !ok || Hash(s.Text(k.Field)) != k.Hash {
			valid = append(valid, k)
		}
	}
	for start := 0; start < len(valid); start += 1000 {
		if _, e := a.Delete(ctx, valid[start:min(start+1000, len(valid))]); e != nil {
			return nil, e
		}
	}
	_, e := a.DB.Exec(`DELETE FROM sources WHERE NOT EXISTS(SELECT 1 FROM translations t WHERE t.entity=sources.entity AND t.field=sources.field AND t.hash=sources.hash) AND NOT EXISTS(SELECT 1 FROM items i WHERE i.entity=sources.entity AND i.field=sources.field AND i.hash=sources.hash AND i.state IN ('queued','running'))`)
	if e != nil {
		return nil, e
	}
	a.DB.Exec(`DELETE FROM meta WHERE key=?`, "cleanup:"+token)
	a.DB.Exec(`DELETE FROM jobs WHERE state='draft' AND expires<?`, now())
	return map[string]any{"deleted": len(valid)}, nil
}
func (a *App) Handle(ctx context.Context, r Request) (any, error) {
	if r.Version != 1 {
		return nil, fail("unsupported_protocol", "Unsupported Metadata Translator protocol version.")
	}
	switch r.Operation {
	case "runtime.status":
		p, e := decode[struct {
			Tokens []string `json:"tokens"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.RuntimeStatus(ctx, p.Tokens)
	case "library.begin":
		p, e := decode[Submit](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.LibraryBegin(ctx, p)
	case "library.get", "library.confirm", "library.cancel":
		p, e := decode[struct {
			ID string `json:"plan_id"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		switch r.Operation {
		case "library.get":
			return a.LibraryGet(ctx, p.ID)
		case "library.confirm":
			return a.LibraryConfirm(ctx, p.ID)
		default:
			return a.LibraryCancel(ctx, p.ID)
		}
	case "resume":
		var p struct {
			Automatic bool `json:"automatic"`
		}
		if len(r.Payload) > 0 {
			parsed, err := decode[struct {
				Automatic bool `json:"automatic"`
			}](r.Payload)
			if err != nil {
				return nil, err
			}
			p = parsed
		}
		if !p.Automatic {
			if err := a.resetRecovery(); err != nil {
				return nil, err
			}
		}
		warning := a.Kick(ctx)
		return map[string]any{"dispatch_error": warning, "recovery_paused": warning == recoveryPausedMessage}, nil
	case "settings.get":
		a.Kick(ctx)
		return a.Settings()
	case "settings.update":
		return a.SaveSettings(r.Payload)
	case "models.list":
		c, e := a.Config()
		if e != nil {
			return nil, e
		}
		models, e := listModels(ctx, c, a.secret())
		if e != nil {
			return nil, e
		}
		return map[string]any{"models": models}, nil
	case "settings.test":
		c, e := a.Config()
		if e != nil {
			return nil, e
		}
		results, e := callModel(ctx, c, a.secret(), "en", map[string]string{"title": "A short example"})
		if e != nil {
			return nil, e
		}
		if results["title"].Err != nil {
			return nil, results["title"].Err
		}
		return map[string]bool{"connected": true}, nil
	case "translations.lookup":
		p, e := decode[struct {
			Keys []Key `json:"keys"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Lookup(ctx, p.Keys)
	case "jobs.preview":
		p, e := decode[Submit](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Preview(ctx, p)
	case "jobs.submit", "translations.retranslate":
		p, e := decode[Submit](r.Payload)
		if e != nil {
			return nil, e
		}
		if r.Operation == "translations.retranslate" {
			p.Force = true
		}
		return a.Submit(ctx, p)
	case "jobs.list":
		p, e := pageOptions(r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Jobs(ctx, p)
	case "jobs.get", "jobs.cancel", "jobs.retry":
		p, e := decode[struct {
			ID string `json:"id"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		if strings.TrimSpace(p.ID) == "" {
			return nil, fail("invalid_request", "Task ID is required.")
		}
		if r.Operation == "jobs.get" {
			a.Kick(ctx)
			items, err := a.JobItems(p.ID)
			if err == nil {
				a.attachSceneLabels(ctx, items.([]map[string]any), false)
			}
			return items, err
		}
		if r.Operation == "jobs.cancel" {
			return a.Cancel(ctx, p.ID)
		}
		return a.Retry(ctx, p.ID)
	case "translations.list":
		p, e := pageOptions(r.Payload)
		if e != nil {
			return nil, e
		}
		result, err := a.Translations(p)
		if err == nil {
			a.attachSceneLabels(ctx, result.(map[string]any)["items"].([]map[string]any), true)
		}
		return result, err
	case "translations.delete_scene":
		p, err := decode[struct {
			Type   string `json:"entity_type"`
			ID     string `json:"id"`
			Locale string `json:"target_locale"`
		}](r.Payload)
		if err != nil {
			return nil, err
		}
		id, e := entityKey(p.Type, p.ID)
		if e != nil {
			return nil, e
		}
		return a.DeleteScene(ctx, id, p.Locale)
	case "translations.delete":
		p, e := decode[struct {
			Keys []Key `json:"keys"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Delete(ctx, p.Keys)
	case "translations.cleanup_preview":
		return a.CleanupPreview(ctx)
	case "translations.cleanup":
		p, e := decode[struct {
			ID string `json:"plan_id"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Cleanup(ctx, p.ID)
	case "worker":
		p, e := decode[struct {
			Token string `json:"token"`
		}](r.Payload)
		if e != nil {
			return nil, e
		}
		return a.Worker(ctx, p.Token)
	default:
		return nil, fail("unknown_operation", "Unknown Metadata Translator operation.")
	}
}
