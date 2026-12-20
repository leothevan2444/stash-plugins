package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"golang.org/x/text/language"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const maxSub = 16 << 20

type File struct {
	ID, Path string
	Duration float64
}
type Caption struct{ Name, Language, Format, Hash, State, Origin string }
type Scene struct {
	ID, Title, Code string
	Files           []File
	Captions        []struct{ Language_code, Caption_type string }
}
type Media struct {
	Scene   Scene
	File    File
	Primary bool
	Stamp   string
	Subs    []Caption
	Tracks  []struct {
		Index       int
		Tags        struct{ Language, Title string }
		Disposition struct{ Default int }
	}
	FFmpeg, Probe string
}

func digest(b []byte) string            { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func stem(s string) string              { return strings.TrimSuffix(s, filepath.Ext(s)) }
func (m Media) path(name string) string { return filepath.Join(filepath.Dir(m.File.Path), name) }
func (m Media) sub(name, hash string) Caption {
	for _, c := range m.Subs {
		if c.Name == name && c.Hash == hash && hash != "" {
			return c
		}
	}
	fail("changed")
	return Caption{}
}
func read(path string) []byte {
	f, e := os.Lstat(path)
	if e != nil || !f.Mode().IsRegular() || f.Size() > maxSub {
		fail("subtitle")
	}
	data, e := os.ReadFile(path)
	check(e, "subtitle")
	return data
}

var cue = regexp.MustCompile(`(?m)^(?:[0-9]{2,}:)?[0-5]\d:[0-5]\d[,.]\d{3}\s+-->\s+(?:[0-9]{2,}:)?[0-5]\d:[0-5]\d[,.]\d{3}`)

func validate(data []byte, format string) {
	if !utf8.Valid(data) || !cue.Match(data) || (format == "vtt" && !strings.HasPrefix(strings.TrimPrefix(string(data), "\ufeff"), "WEBVTT")) {
		fail("subtitle")
	}
}
func (a *App) media(scene, file string, probe bool) Media {
	var out struct {
		FindScene     Scene
		Configuration struct {
			General struct{ FFmpegPath, FFprobePath string }
		}
	}
	a.gql(`query($id:ID!){findScene(id:$id){id title code files{id path duration} captions{language_code caption_type}} configuration{general{ffmpegPath ffprobePath}}}`, M{"id": scene}, &out)
	m := Media{Scene: out.FindScene, FFmpeg: out.Configuration.General.FFmpegPath, Probe: out.Configuration.General.FFprobePath, Subs: []Caption{}}
	for i, f := range m.Scene.Files {
		if file == "" || file == f.ID {
			m.File = f
			m.Primary = i == 0
			break
		}
	}
	path := m.File.Path
	real, e := filepath.EvalSymlinks(path)
	if e != nil || real != path || !filepath.IsAbs(path) {
		fail("media")
	}
	f, e := os.Stat(path)
	if e != nil || !f.Mode().IsRegular() {
		fail("media")
	}
	m.Stamp = digest([]byte(fmt.Sprintf("%s:%d:%d:%d", path, f.Size(), f.ModTime().UnixNano(), f.Sys().(*syscall.Stat_t).Ino)))
	if m.FFmpeg == "" {
		m.FFmpeg = "ffmpeg"
	}
	if m.Probe == "" {
		m.Probe = "ffprobe"
	}
	if probe {
		m.probeAudio()
	}
	entries, e := os.ReadDir(filepath.Dir(path))
	check(e, "media")
	base := stem(filepath.Base(path))
	for _, d := range entries {
		name := d.Name()
		if !strings.HasPrefix(name, base+".") {
			continue
		}
		ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
		if ext != "srt" && ext != "vtt" {
			if stem(name) == base && name != filepath.Base(path) && strings.Contains("|mp4|mkv|avi|webm|mov|ts|wmv|m4v|flv|m2ts|mpg|mpeg|vob|", "|"+ext+"|") {
				m.Stamp = ""
			}
			continue
		}
		lang := "00"
		if stem(name) != base {
			lang = strings.TrimPrefix(stem(name), base+".")
			if _, err := language.ParseBase(lang); err != nil {
				continue
			}
			lang = strings.ToLower(lang)
		}
		c := Caption{Name: name, Language: lang, Format: ext, State: "external"}
		for _, indexed := range m.Scene.Captions {
			if m.Primary && indexed.Language_code == lang && indexed.Caption_type == ext {
				c.State = "indexed"
			}
		}
		func() {
			defer func() {
				if recover() != nil {
					c.State = "invalid"
				}
			}()
			b := read(m.path(name))
			c.Hash = digest(b)
			validate(b, ext)
		}()
		m.Subs = append(m.Subs, c)
	}
	return m
}
func (a *App) inspect(p Payload, probe bool) any {
	m := a.media(p.Scene, p.File, probe)
	a.identifySources(&m)
	return M{"Files": m.Scene.Files, "File": m.File.ID, "Primary": m.Primary, "Subs": m.Subs, "Tracks": m.Tracks, "Ambiguous": m.Stamp == ""}
}
func (a *App) scan(path string) string {
	var out struct{ MetadataScan string }
	a.gql(`mutation($input:ScanMetadataInput!){metadataScan(input:$input)}`, M{"input": M{"paths": []string{path}, "rescan": true, "scanGenerateCovers": false, "scanGeneratePreviews": false, "scanGenerateSprites": false, "scanGeneratePhashes": false}}, &out)
	return out.MetadataScan
}
func (a *App) playable(m Media, x Artifact) bool {
	for _, c := range m.Subs {
		if c.State == "indexed" && c.Hash == x.Hash && c.Language == x.Language && c.Format == x.Format {
			req, _ := http.NewRequest("GET", a.base+"/scene/"+m.Scene.ID+"/caption?lang="+x.Language+"&type="+x.Format, nil)
			if a.cookie != nil {
				req.AddCookie(a.cookie)
			}
			r, e := client.Do(req)
			check(e, "stash")
			defer r.Body.Close()
			data, e := io.ReadAll(io.LimitReader(r.Body, maxSub))
			check(e, "stash")
			return r.StatusCode == 200 && strings.HasPrefix(string(data), "WEBVTT") && cue.Match(data)
		}
	}
	return false
}
func (a *App) backup(data []byte, c Caption) {
	name := filepath.Join(a.dir, "backups", c.Hash+"."+c.Format)
	check(os.WriteFile(name, data, 0600), "storage")
	if digest(read(name)) != c.Hash {
		fail("storage")
	}
}
func (a *App) manage(p Payload, op string) any {
	if op == "delete" {
		if p.File == "" {
			p.File = a.media(p.Scene, "", false).File.ID
		}
		defer a.lock(lockKey("file", p.File))()
	}
	m := a.media(p.Scene, p.File, false)
	c := m.sub(p.Source, p.Hash)
	path := m.path(c.Name)
	data := read(path)
	if digest(data) != p.Hash {
		fail("changed")
	}
	if op == "download" {
		return M{"Name": c.Name, "Data": data}
	}
	if !p.Confirm || m.Stamp == "" {
		fail("confirm")
	}
	a.backup(data, c)
	if digest(read(path)) != c.Hash {
		fail("changed")
	}
	check(os.Remove(path), "readonly")
	a.exec("DELETE FROM subtitle_sources WHERE file=? AND language=? AND format=?", m.File.ID, c.Language, c.Format)
	return a.scan(m.File.Path)
}
func (a *App) extract(m Media, j *Job, path string) {
	if j.Mode == "translate" {
		c := m.sub(j.Source.Name, j.Source.Hash)
		b := read(m.path(c.Name))
		if digest(b) != c.Hash {
			fail("changed")
		}
		validate(b, c.Format)
		check(os.WriteFile(path, b, 0600), "storage")
		return
	}
	ctx, stop := context.WithTimeout(context.Background(), 30*time.Minute)
	defer stop()
	tmp := path + ".part"
	defer os.Remove(tmp)
	cmd := exec.CommandContext(ctx, m.FFmpeg, "-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y", "-i", m.File.Path, "-map", fmt.Sprintf("0:%d", j.Track), "-vn", "-sn", "-dn", "-map_metadata", "-1", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0", "-c:a", "flac", "-f", "flac", tmp)
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err := a.runExtraction(cmd, j, m.File.Duration); err != nil {
		var space syscall.Statfs_t
		if syscall.Statfs(filepath.Dir(path), &space) == nil && space.Bavail*uint64(space.Bsize) < 1<<20 {
			fail("space")
		}
		fail("audio")
	}
	check(os.Rename(tmp, path), "storage")
}

func (m *Media) probeAudio() {
	ctx, stop := context.WithTimeout(context.Background(), 15*time.Second)
	defer stop()
	b, e := exec.CommandContext(ctx, m.Probe, "-v", "error", "-select_streams", "a", "-show_entries", "stream=index:stream_tags=language,title:stream_disposition=default", "-of", "json", m.File.Path).Output()
	if e == nil {
		_ = json.Unmarshal(b, &struct {
			Streams any `json:"streams"`
		}{Streams: &m.Tracks})
	}
}
