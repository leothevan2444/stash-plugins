package translator

import (
	"context"
	"encoding/hex"
)

// RuntimeStatus is a read-only snapshot. Tokens retain their native job ownership
// role; only the web UI replaces their presentation with scene metadata.
func (a *App) RuntimeStatus(ctx context.Context, tokens []string) (any, error) {
	if len(tokens) > 32 {
		return nil, fail("too_many_tokens", "Query at most 32 dispatch tokens at a time.")
	}
	out := []map[string]any{}
	for _, token := range uniqueIDs(tokens) {
		if raw, err := hex.DecodeString(token); err != nil || len(raw) != 16 {
			return nil, fail("invalid_token", "Invalid dispatch token.")
		}
		entry := map[string]any{"token": token, "state": "inactive", "scenes": []map[string]any{}}
		rows, err := a.DB.QueryContext(ctx, `SELECT w.phase,i.entity,i.locale FROM worker w
 LEFT JOIN items i ON i.owner=w.token AND i.state='running'
 AND EXISTS(SELECT 1 FROM epochs e WHERE e.entity=i.entity AND e.field=i.field AND e.hash=i.hash AND e.locale=i.locale AND e.generation=i.generation)
 AND EXISTS(SELECT 1 FROM job_items ji JOIN jobs j ON j.id=ji.job WHERE ji.item=i.id AND j.state='queued')
 WHERE w.token=? AND w.expires>? GROUP BY w.phase,i.entity,i.locale ORDER BY i.entity,i.locale`, token, now())
		if err != nil {
			return nil, err
		}
		scenes := []map[string]any{}
		for rows.Next() {
			var phase string
			var entity, locale *string
			if err = rows.Scan(&phase, &entity, &locale); err != nil {
				rows.Close()
				return nil, err
			}
			entry["state"] = phase
			if entity != nil && locale != nil {
				scenes = append(scenes, map[string]any{"entity_id": *entity, "target_locale": *locale})
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		// Close the SQLite cursor before reading config or fetching scene labels.
		if len(scenes) > 0 {
			a.attachSceneLabels(ctx, scenes, false)
		}
		if entry["state"] == "running" {
			var planID string
			if a.DB.QueryRow(`SELECT p.job FROM library_plans p JOIN jobs j ON j.id=p.job WHERE p.phase IN ('enumerating','checking','enqueuing') AND (j.state='preparing' OR (j.state='draft' AND j.expires>?)) ORDER BY j.created,p.job LIMIT 1`, now()).Scan(&planID) == nil {
				if plan, e := a.libraryStatus(planID); e == nil {
					entry["preparation"] = plan
				}
			}
		}
		entry["scenes"] = scenes
		out = append(out, entry)
	}
	return out, nil
}
