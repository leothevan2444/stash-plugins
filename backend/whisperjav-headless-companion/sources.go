package main

// Seed the independent index once from completed deliveries made before it existed.
func (a *App) importSources() {
	tx, err := a.db.Begin()
	check(err, "storage")
	defer tx.Rollback()
	result, err := tx.Exec("INSERT OR IGNORE INTO kv VALUES('sources_initialized','1')")
	check(err, "storage")
	if n, _ := result.RowsAffected(); n > 0 {
		_, err = tx.Exec(`INSERT OR IGNORE INTO subtitle_sources(file,language,format,hash,role)
    SELECT jobs.file, value->>'Language',value->>'Format',value->>'Hash',value->>'Role'
    FROM jobs,json_each(body,'$.Artifacts')
    WHERE value->>'State' IN ('synced','written','scanning')
      AND length(value->>'Hash')=64 AND value->>'Role' IN ('original','translation')
    ORDER BY jobs.rowid DESC`)
		check(err, "storage")
	}
	check(tx.Commit(), "storage")
}

func (a *App) recordSource(file string, x Artifact) {
	a.exec("INSERT OR REPLACE INTO subtitle_sources(file,language,format,hash,role) VALUES(?,?,?,?,?)",
		file, x.Language, x.Format, x.Hash, x.Role)
}

func (a *App) identifySources(m *Media) {
	rows, e := a.db.Query("SELECT language,format,hash,role FROM subtitle_sources WHERE file=?", m.File.ID)
	check(e, "storage")
	defer rows.Close()
	for rows.Next() {
		var lang, format, hash, role string
		check(rows.Scan(&lang, &format, &hash, &role), "storage")
		for i, c := range m.Subs {
			if c.Language == lang && c.Format == format && c.Hash == hash && hash != "" {
				m.Subs[i].Origin = role
			}
		}
	}
	check(rows.Err(), "storage")
}
