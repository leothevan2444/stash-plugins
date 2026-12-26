package translator

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
)

// Stash waits for creation hooks. Persist only the ID, then let a short-lived
// child wake the ordinary queue after the hook returns. No provider work here.
func (a *App) OnCreate(scene string, server Connection, tag bool) error {
	n, err := strconv.ParseUint(scene, 10, 64)
	if err != nil || n == 0 {
		return nil
	}
	cfg, err := a.Config()
	setting := "$.translate_on_create"
	enabled := cfg.OnCreate
	if tag {
		setting = "$.translate_tags_on_create"
		enabled = cfg.TagOnCreate && len(cfg.TagFields) > 0
		scene = "tag:" + scene
	}
	if err != nil || !enabled {
		return err
	}
	if _, err = a.DB.Exec("PRAGMA busy_timeout=500"); err != nil {
		return err
	}
	result, err := a.DB.Exec(`INSERT OR IGNORE INTO meta(key,value) SELECT 'ingest:'||?,?
 WHERE EXISTS(SELECT 1 FROM meta WHERE key='settings' AND json_extract(value,?)=1)`, scene, scene, setting)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count == 0 {
		return nil
	}
	f, err := os.OpenFile(filepath.Join(a.Dir, "ingest.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if err == syscall.EWOULDBLOCK {
			return nil
		}
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	r, w, err := os.Pipe()
	if err != nil {
		return err
	}
	defer r.Close()
	defer w.Close()
	cmd := exec.Command(exe, "wake")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Stdin = r
	cmd.ExtraFiles = []*os.File{f}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer cmd.Process.Release()
	return json.NewEncoder(w).Encode(Input{Server: server, Args: json.RawMessage(`{"version":1,"operation":"wake"}`)})
}

func (s *Stash) InterfaceLanguage(ctx context.Context) (string, error) {
	var out struct {
		Configuration struct{ Interface struct{ Language string } }
	}
	err := s.query(ctx, `{configuration{interface{language}}}`, nil, &out)
	return out.Configuration.Interface.Language, err
}

func (a *App) importNewScenes(ctx context.Context, c Config) error {
	if (!c.OnCreate && !c.TagOnCreate) || c.Model == "" || c.BaseURL == "" {
		return nil
	}
	rows, err := a.DB.Query("SELECT value FROM meta WHERE key GLOB 'ingest:*' ORDER BY rowid LIMIT 100")
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var scene string
		if err = rows.Scan(&scene); err != nil {
			return err
		}
		if !isTag(scene) {
			scene = "scene:" + scene
		}
		ids = append(ids, scene)
	}
	if err = rows.Err(); err != nil || len(ids) == 0 {
		return err
	}
	rows.Close()
	target := c.Language
	if target == "interface" {
		host, ok := a.Host.(interface {
			InterfaceLanguage(context.Context) (string, error)
		})
		if !ok {
			return fail("language", "Stash interface language is unavailable.")
		}
		target, err = host.InterfaceLanguage(ctx)
		if err != nil {
			return err
		}
	}
	in := Submit{IDs: ids, Fields: append(c.Fields, c.TagFields...), Locale: target}
	if err = a.validateSubmit(&in); err != nil {
		return err
	}
	scenes, err := a.metadata(ctx, ids, len(c.TagFields) > 0)
	if err != nil {
		return err
	}
	return a.transaction(ctx, func(tx *sql.Tx) error {
		var settings string
		if e := tx.QueryRow("SELECT value FROM meta WHERE key='settings'").Scan(&settings); e != nil {
			return e
		}
		var current Config
		if e := json.Unmarshal([]byte(settings), &current); e != nil {
			return e
		}
		accepted := map[string]bool{}
		for _, scene := range ids {
			value := rawID(scene)
			if isTag(scene) {
				value = scene
			}
			r, e := tx.Exec("DELETE FROM meta WHERE key=?", "ingest:"+value)
			if e != nil {
				return e
			}
			count, _ := r.RowsAffected()
			accepted[scene] = count > 0 && ((isTag(scene) && current.TagOnCreate) || (!isTag(scene) && current.OnCreate))
		}
		selected := []Scene{}
		for _, s := range scenes {
			if accepted[s.ID] {
				selected = append(selected, s)
			}
		}
		if len(selected) == 0 {
			return nil
		}
		token := id()
		onlyTags := true
		for _, s := range selected {
			if !isTag(s.ID) {
				onlyTags = false
			}
		}
		if onlyTags {
			in.Fields = c.TagFields
		}
		fields, _ := json.Marshal(in.Fields)
		if _, e := tx.Exec("INSERT INTO jobs VALUES(?,'queued',?,?,?,0)", token, in.Locale, string(fields), now()); e != nil {
			return e
		}
		if e := a.enqueueMetadata(tx, token, in, selected); e != nil {
			return e
		}
		_, e := tx.Exec("DELETE FROM jobs WHERE id=? AND NOT EXISTS(SELECT 1 FROM job_items WHERE job=?)", token, token)
		return e
	})
}
