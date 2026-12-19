package main

import "strings"

type Track struct{ Language, Format, Origin string }
type Badge struct {
	Tracks []Track
	Active bool
}

// Use Stash's index and saved source records. Rendering a wall never opens media.
func (a *App) cards(ids []string) any {
	if len(ids) == 0 || len(ids) > 100 {
		fail("input")
	}
	var res struct{ FindScenes struct{ Scenes []Scene } }
	a.gql(`query($ids:[ID!]){findScenes(ids:$ids,filter:{per_page:-1}){scenes{id files{id} captions{language_code caption_type}}}}`, M{"ids": ids}, &res)
	out := map[string]*Badge{}
	files := map[string]*Badge{}
	for _, s := range res.FindScenes.Scenes {
		b := &Badge{Tracks: []Track{}}
		out[s.ID] = b
		if len(s.Files) > 0 {
			files[s.Files[0].ID] = b
		}
		for _, c := range s.Captions {
			b.Tracks = append(b.Tracks, Track{Language: c.Language_code, Format: c.Caption_type})
		}
	}
	args := []any{}
	for file := range files {
		args = append(args, file)
	}
	if len(args) > 0 {
		query := "SELECT file,language,format,role FROM subtitle_sources WHERE file IN (" + strings.TrimSuffix(strings.Repeat("?,", len(args)), ",") + ")"
		rows, err := a.db.Query(query, args...)
		check(err, "storage")
		defer rows.Close()
		for rows.Next() {
			var file, lang, format, origin string
			check(rows.Scan(&file, &lang, &format, &origin), "storage")
			for i, t := range files[file].Tracks {
				if t.Language == lang && t.Format == format {
					files[file].Tracks[i].Origin = origin
				}
			}
		}
		check(rows.Err(), "storage")
		rows.Close()
	}
	args = nil
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := a.db.Query("SELECT DISTINCT scene FROM jobs WHERE due IS NOT NULL AND scene IN ("+strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")+")", args...)
	check(err, "storage")
	defer rows.Close()
	for rows.Next() {
		var id string
		check(rows.Scan(&id), "storage")
		if b := out[id]; b != nil {
			b.Active = true
		}
	}
	check(rows.Err(), "storage")
	return out
}
