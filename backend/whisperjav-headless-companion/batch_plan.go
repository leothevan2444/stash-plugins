package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"golang.org/x/text/language"
)

// A draft freezes membership, not file contents. Revalidate every input before upload.
type Candidate struct {
	Scene, File, Code string
	Tracks            []string
}
type Scope struct {
	Selected            bool
	IDs                 []string
	Filter, SceneFilter M
}
type Plan struct {
	Mode       string
	Options    Options
	MatchAudio bool
}

var codes = map[string]string{
	"japanese": "ja", "korean": "ko", "chinese": "zh", "english": "en", "indonesian": "id",
	"portuguese": "pt", "spanish": "es", "french": "fr", "italian": "it", "thai": "th",
}

func lang(s string) string {
	b, err := language.ParseBase(strings.ToLower(s))
	if err != nil {
		return ""
	}
	return b.String()
}

func (p Plan) validate() {
	o := p.Options
	if !slices.Contains([]string{"generate", "both", "translate", "complete"}, p.Mode) ||
		!slices.Contains([]string{"srt", "vtt"}, o.Format) || codes[o.Language] == "" ||
		(p.Mode != "generate" && (codes[o.Target] == "" || o.Language == o.Target)) {
		fail("batch_languages")
	}
}

// Only translate and complete may send existing sidecars to Headless.
func (p Plan) decide(tracks []string) (mode, reason string) {
	src, dst := codes[p.Options.Language], codes[p.Options.Target]
	if src == "" && len(tracks) > 0 {
		return "", "covered"
	}
	n, target := 0, false
	for _, v := range tracks {
		switch lang(v) {
		case "":
			return "", "unknown_language"
		case src:
			n++
		case dst:
			target = true
		}
	}
	if p.Mode == "translate" || p.Mode == "complete" && n > 0 {
		if target {
			return "", "covered"
		}
		if n == 0 {
			return "", "no_source"
		}
		if n > 1 {
			return "", "multiple_sources"
		}
		return "translate", ""
	}
	if n > 0 {
		return "", "covered"
	}
	if p.Mode == "generate" || target {
		return "generate", ""
	}
	return "both", ""
}

func (a *App) snapshot(s Scope) []Candidate {
	if s.Selected && len(s.IDs) == 0 || !s.Selected && s.Filter == nil {
		fail("input")
	}
	var result []Candidate
	seen := map[string]bool{}
	const size = 100
	for page := 1; ; page++ {
		filter := M{"sort": "id", "direction": "ASC", "per_page": size, "page": page}
		vars := M{"filter": filter}
		if s.Selected {
			start := (page - 1) * size
			vars["ids"] = s.IDs[start:min(start+size, len(s.IDs))]
			filter["page"] = 1
		} else {
			if q, ok := s.Filter["q"]; ok {
				filter["q"] = q
			}
			vars["scene_filter"] = s.SceneFilter
		}
		var out struct{ FindScenes struct{ Scenes []Scene } }
		a.gql(`query($ids:[ID!],$scene_filter:SceneFilterType,$filter:FindFilterType){findScenes(ids:$ids,scene_filter:$scene_filter,filter:$filter){scenes{id code files{id} captions{language_code caption_type}}}}`, vars, &out)
		rows := out.FindScenes.Scenes
		before := len(result)
		for _, row := range rows {
			if seen[row.ID] {
				continue
			}
			seen[row.ID] = true
			c := Candidate{Scene: row.ID, Code: strings.TrimSpace(row.Code)}
			if len(row.Files) > 0 {
				c.File = row.Files[0].ID
			}
			for _, track := range row.Captions {
				if track.Caption_type == "srt" || track.Caption_type == "vtt" {
					c.Tracks = append(c.Tracks, track.Language_code)
				}
			}
			result = append(result, c)
		}
		if s.Selected {
			if page*size >= len(s.IDs) {
				break
			}
		} else if len(rows) < size {
			break
		} else if before == len(result) {
			fail("stash")
		}
	}
	return result
}

func (a *App) draft(s Scope) M {
	candidates := a.snapshot(s)
	id := rand.Text()
	a.exec("DELETE FROM drafts WHERE created<?", now()-3600)
	a.exec("INSERT INTO drafts VALUES(?,?,?,?)", id, now(), a.cfg.URL, encode(candidates))
	return M{"ID": id, "Total": len(candidates)}
}

func (a *App) plan(p Payload, start bool) M {
	plan := Plan{p.Mode, p.Options, p.MatchAudio}
	plan.validate()
	var data, server string
	check(a.db.QueryRow("SELECT body,server FROM drafts WHERE id=? AND created>=?", p.ID, now()-3600).Scan(&data, &server), "draft")
	if server != a.cfg.URL {
		fail("server_changed")
	}
	var items []Candidate
	check(json.Unmarshal([]byte(data), &items), "storage")
	return a.schedule(p, start, items, nil)
}
func (a *App) schedule(p Payload, start bool, items []Candidate, imports []string) M {
	plan := Plan{p.Mode, p.Options, p.MatchAudio}
	server := a.cfg.URL
	var limit int64
	if start {
		c := a.capabilities()
		if p.Mode != "generate" && len(c.Providers) == 0 {
			fail("translation")
		}
		if p.Mode != "generate" && p.Options.Provider != "" {
			if _, ok := c.Providers[p.Options.Provider]; !ok {
				fail("translation")
			}
		}
		if p.Mode != "translate" && p.Options.Pipeline != "" && !c.Pipelines[p.Options.Pipeline].Available {
			fail("http_422")
		}
		limit = c.Max_upload_mb << 20
		defer a.lock("submit")()
	}
	tx, err := a.db.Begin()
	check(err, "storage")
	defer tx.Rollback()
	if len(imports) > 0 {
		var enabled bool
		check(tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM kv WHERE k='config' AND json_extract(v,'$.Settings.GenerateOnCreate')=1 AND json_extract(v,'$.Settings.URL')=?)`, server).Scan(&enabled), "storage")
		if !enabled {
			return nil
		}
		for _, id := range imports {
			r, e := tx.Exec("DELETE FROM kv WHERE k=?", "ingest:"+id)
			check(e, "storage")
			if n, _ := r.RowsAffected(); n == 0 {
				return nil
			}
		}
		if len(items) == 0 {
			check(tx.Commit(), "storage")
			return nil
		}
	}
	created := now()
	if start {
		_, err = tx.Exec("INSERT INTO batches(id,created,plan) VALUES(?,?,?)", p.ID, created, encode(plan))
		check(err, "busy")
	}
	rows, err := tx.Query("SELECT file FROM jobs WHERE due IS NOT NULL")
	check(err, "storage")
	busy := map[string]bool{}
	for rows.Next() {
		var f string
		check(rows.Scan(&f), "storage")
		busy[f] = true
	}
	check(rows.Err(), "storage")
	rows.Close()
	counts := map[string]int{}
	count := 0
	var insert *sql.Stmt
	if start {
		insert, err = tx.Prepare("INSERT INTO jobs(id,scene,file,body,due,batch,phase) VALUES(?,?,?,?,?,?,?)")
		check(err, "storage")
		defer insert.Close()
	}
	for _, c := range items {
		mode, why := plan.decide(c.Tracks)
		if c.File == "" {
			why = "media"
		} else if busy[c.File] {
			why = "busy"
		}
		key := mode
		if why != "" {
			key = why
		} else {
			count++
			busy[c.File] = true
		}
		counts[key]++
		if !start {
			continue
		}
		j := Job{ID: rand.Text(), Batch: p.ID, Scene: c.Scene, File: c.File, Code: c.Code, Label: c.Code, Mode: mode, Options: p.Options,
			Created: created, Server: server, Limit: limit, Track: -1, Status: "waiting", Active: true, Artifacts: []Artifact{}}
		var due any = int64(0)
		if why != "" {
			j.Mode = p.Mode
			j.Active = false
			j.Status = "skipped"
			j.Problem = why
			due = nil
		}
		_, err = insert.Exec(j.ID, j.Scene, j.File, encode(j), due, p.ID, j.Status)
		check(err, "storage")
	}
	if start {
		if count == 0 && len(imports) == 0 {
			fail("nothing")
		}
		_, err = tx.Exec("DELETE FROM drafts WHERE id=?", p.ID)
		check(err, "storage")
		check(tx.Commit(), "storage")
		a.kick()
	}
	return M{"ID": p.ID, "Counts": counts, "Count": count}
}

func (a *App) prepareBatch(j *Job, plan Plan) {
	m := a.media(j.Scene, j.File, false)
	if j.Stamp != "" && j.Stamp != m.Stamp {
		fail("changed")
	}
	if !m.Primary || m.Stamp == "" {
		fail("changed")
	}
	var tracks []string
	for _, sub := range m.Subs {
		if sub.State == "invalid" {
			fail("subtitle")
		}
		tracks = append(tracks, sub.Language)
	}
	mode, why := plan.decide(tracks)
	if why != "" {
		j.Status = "skipped"
		j.Problem = why
		j.Active = false
		return
	}
	// A changed file must never silently switch the confirmed upload type.
	if (mode == "translate") != (j.Mode == "translate") || (mode == "both" && j.Mode == "generate") {
		fail("changed")
	}
	p := Payload{Mode: mode, Options: j.Options, Track: -1}
	if mode == "translate" {
		for _, c := range m.Subs {
			if lang(c.Language) == codes[j.Options.Language] {
				p.Source = c.Name
				p.Hash = c.Hash
			}
		}
	} else {
		m.probeAudio()
		if plan.MatchAudio {
			for _, t := range m.Tracks {
				if lang(t.Tags.Language) == codes[j.Options.Language] {
					p.Track = t.Index
					break
				}
			}
			if p.Track < 0 {
				fail("no_track")
			}
		}
	}
	j.Mode = mode
	j.Code = strings.TrimSpace(m.Scene.Code)
	j.Label = strings.TrimSpace(j.Code + " " + m.Scene.Title)
	j.Stamp = m.Stamp
	prepareInput(m, p, j)
	j.Status = "pending"
}
