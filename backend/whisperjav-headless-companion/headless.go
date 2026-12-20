package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"
)

var identifier = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

type Capabilities struct {
	Languages, Translation_sources, Translation_targets, Formats []string
	Pipelines                                                    map[string]struct {
		Available bool
		Models    map[string]struct{ Available bool }
	}
	Providers            map[string]struct{ Models []string }
	Translation_defaults struct{ Default_source, Default_target, Default_provider string }
	Max_upload_mb        int64
}
type Remote struct {
	Held              bool
	StageSeconds      map[string]float64 `json:"stage_seconds"`
	ID, Status, Stage string
	Progress          struct{ Percent *float64 }
	Translation_retry bool
	Attempt           int
	Artifacts         []Artifact
	Warnings          []json.RawMessage
	Error             json.RawMessage
}
type Artifact struct {
	ID, Role, Format, Language           string
	Size                                 int64
	Partial                              bool
	State, Problem, Hash, Scan, Existing string
	Replaceable                          bool
	Attempts                             int
	Scanned                              int64
}

func (a *App) request(method, path string, body io.Reader, kind, key string, length int64, limit int64) []byte {
	if a.cfg.URL == "" {
		fail("address")
	}
	req, e := http.NewRequest(method, a.cfg.URL+path, body)
	check(e, "address")
	if a.key != "" {
		req.Header.Set("Authorization", "Bearer "+a.key)
	}
	if kind != "" {
		req.Header.Set("Content-Type", kind)
		req.ContentLength = length
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	c := *client
	if body != nil {
		c.Timeout = 15 * time.Minute
	}
	r, e := c.Do(req)
	check(e, "network")
	defer r.Body.Close()
	if r.StatusCode < 200 || r.StatusCode >= 300 {
		fail(fmt.Sprintf("http_%d", r.StatusCode))
	}
	b, e := io.ReadAll(io.LimitReader(r.Body, limit+1))
	check(e, "network")
	if int64(len(b)) > limit {
		fail("limit")
	}
	return b
}
func (a *App) api(method, path string, out any) {
	check(json.Unmarshal(a.request(method, "/api/v1/"+path, nil, "", "", 0, 4<<20), out), "response")
}
func (a *App) capabilities() Capabilities {
	var status struct{ Ready bool }
	a.api("GET", "status", &status)
	if !status.Ready {
		fail("not_ready")
	}
	var c Capabilities
	a.api("GET", "capabilities", &c)
	if c.Max_upload_mb <= 0 || len(c.Pipelines) == 0 {
		fail("response")
	}
	return c
}

// Never expose a local path or allow a studio code to add multipart headers.
func uploadBase(code, scene string) string {
	base := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`/\:*?"<>|`, r) {
			return '_'
		}
		return r
	}, code)
	base = strings.Trim(strings.TrimSpace(base), ". ")
	if strings.Trim(base, "_ ") == "" {
		return "scene-" + scene
	}
	return base
}

func (j *Job) params() M {
	o := j.Options
	tr := M{}
	engine := M{}
	output := M{"format": o.Format}
	for k, v := range map[string]string{"target": o.Target, "provider": o.Provider, "model": o.TranslationModel} {
		if v != "" {
			tr[k] = v
		}
	}
	data := M{"output": output, "client_id": j.ID}
	if len(j.Tags) > 0 {
		data["tags"] = j.Tags
	}
	if j.Mode == "translate" {
		data["translation"] = tr
		if o.Language != "" {
			data["language"] = o.Language
		}
	} else {
		for k, v := range map[string]string{"language": o.Language, "pipeline": o.Pipeline, "model": o.Model} {
			if v != "" {
				engine[k] = v
			}
		}
		data["engine"] = engine
		output["signature"] = false
		if j.Mode == "both" {
			tr["enabled"] = true
			data["translation"] = tr
		}
	}
	return data
}
func (a *App) upload(j *Job, path string) string {
	f, e := os.Open(path)
	check(e, "input_missing")
	defer f.Close()
	info, e := f.Stat()
	check(e, "input_missing")
	if info.Size() > j.Limit {
		fail("limit")
	}
	var form bytes.Buffer
	w := multipart.NewWriter(&form)
	check(w.WriteField("request", encode(j.params())), "input")
	ext, route := "flac", "transcribe"
	if j.Mode == "translate" {
		ext = j.Source.Format
		route = "translate"
	}
	base := j.UploadBase
	if base == "" {
		// A pre-upgrade transfer may have reached Headless before the response was lost.
		base = "input"
	}
	_, e = w.CreateFormFile("file", base+"."+ext)
	check(e, "input")
	n := form.Len()
	check(w.Close(), "input")
	input := a.queue.uploadReader(j.ID, f, info.Size())
	body := io.MultiReader(bytes.NewReader(form.Bytes()[:n]), input, bytes.NewReader(form.Bytes()[n:]))
	raw := a.request("POST", "/api/v1/"+route, body, w.FormDataContentType(), j.ID, info.Size()+int64(form.Len()), 4<<20)
	var out Remote
	check(json.Unmarshal(raw, &out), "response")
	if !identifier.MatchString(out.ID) {
		fail("response")
	}
	return out.ID
}
func remoteError(raw json.RawMessage) string {
	var code string
	if json.Unmarshal(raw, &code) == nil && identifier.MatchString(code) {
		return code
	}
	var e struct{ Code string }
	_ = json.Unmarshal(raw, &e)
	if identifier.MatchString(e.Code) {
		return e.Code
	}
	if len(raw) > 0 && strings.TrimSpace(string(raw)) != "null" {
		return "remote_failed"
	}
	return ""
}
