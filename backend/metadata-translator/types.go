package translator

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/text/language"
)

type Connection struct {
	Scheme        string
	Host          string
	Port          int
	Dir           string
	SessionCookie *http.Cookie
}
type Input struct {
	Server Connection      `json:"server_connection"`
	Args   json.RawMessage `json:"args"`
}
type Request struct {
	HookContext struct{ ID json.Number } `json:"hookContext"`
	Version     int                      `json:"version"`
	Operation   string                   `json:"operation"`
	Payload     json.RawMessage          `json:"payload"`
}
type Fault struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

func (e *Fault) Error() string        { return e.Message }
func fail(code, message string) error { return &Fault{Code: code, Message: message} }

type Response struct {
	Version int    `json:"version"`
	OK      bool   `json:"ok"`
	Data    any    `json:"data,omitempty"`
	Error   *Fault `json:"error,omitempty"`
}

func Reply(data any, err error) Response {
	r := Response{Version: 1, OK: err == nil, Data: data}
	if err != nil {
		r.Data = nil
		var f *Fault
		if errors.As(err, &f) {
			r.Error = f
		} else {
			var coded interface{ Code() int }
			if errors.As(err, &coded) && (coded.Code()&255 == 5 || coded.Code()&255 == 6) {
				r.Error = &Fault{Code: "storage_busy", Message: "The translation database is busy; retry the operation.", Retryable: true}
			} else {
				r.Error = &Fault{Code: "internal", Message: "Metadata Translator operation failed. Check server storage and connectivity."}
			}
		}
	}
	return r
}

type Config struct {
	TagOnCreate bool     `json:"translate_tags_on_create"`
	TagFields   []string `json:"tag_fields"`
	OnCreate    bool     `json:"translate_on_create"`
	Language    string   `json:"language"`
	SceneLabel  string   `json:"scene_label"`
	Fields      []string `json:"fields"`
	Auto        bool     `json:"auto_translate"`
	BaseURL     string   `json:"base_url"`
	Model       string   `json:"model"`
	Timeout     int      `json:"timeout"`
	Concurrency int      `json:"concurrency"`
	Retries     int      `json:"max_retries"`
	Prompt      string   `json:"custom_prompt"`
	Parameters  string   `json:"request_parameters"`
}

func DefaultConfig() Config {
	return Config{TagFields: []string{"name"}, Language: "interface", SceneLabel: "id", Fields: []string{"title", "details"}, Auto: true, Timeout: 60, Concurrency: 2, Retries: 2}
}
func (c *Config) Validate() error {
	c.SceneLabel = strings.TrimSpace(c.SceneLabel)
	if c.SceneLabel == "" {
		c.SceneLabel = "id"
	}
	if c.SceneLabel != "id" && c.SceneLabel != "code" && c.SceneLabel != "title" {
		return fail("invalid_settings", "Choose scene ID, studio code or title for scene labels.")
	}
	if len(c.Fields) == 0 {
		return fail("invalid_fields", "Select at least one translation field.")
	}
	tags := map[string]bool{}
	for _, f := range c.TagFields {
		if !tagField(f) {
			return fail("invalid_fields", "Invalid tag field.")
		}
		tags[f] = true
	}
	c.TagFields = []string{}
	for _, f := range []string{"name", "description"} {
		if tags[f] {
			c.TagFields = append(c.TagFields, f)
		}
	}
	selected := map[string]bool{}
	for _, field := range c.Fields {
		if field != "title" && field != "details" {
			return fail("invalid_fields", "Only scene title and details are supported.")
		}
		selected[field] = true
	}
	c.Fields = nil
	for _, field := range []string{"title", "details"} {
		if selected[field] {
			c.Fields = append(c.Fields, field)
		}
	}
	c.Language = strings.TrimSpace(c.Language)
	if c.Language != "interface" {
		if _, err := Locale(c.Language); err != nil {
			return err
		}
	}
	if c.Timeout < 5 || c.Timeout > 300 || c.Concurrency < 1 || c.Concurrency > 8 || c.Retries < 0 || c.Retries > 5 {
		return fail("invalid_settings", "Timeout must be 5–300 seconds, concurrency 1–8, and retries 0–5.")
	}
	c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	if c.BaseURL != "" {
		u, e := url.Parse(c.BaseURL)
		if e != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return fail("invalid_settings", "Enter an HTTP(S) API base URL without credentials, query, or fragment.")
		}
	}
	c.Model = strings.TrimSpace(c.Model)
	_, err := requestParameters(c.Parameters)
	return err
}
func Locale(raw string) (string, error) {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "_", "-"))
	tag, err := language.Parse(raw)
	if err != nil || raw == "" || raw == "und" || raw == "mul" || raw == "zxx" {
		return "", fail("invalid_locale", "Enter a valid BCP 47 target language.")
	}
	base, _ := tag.Base()
	if tag.String() == "und" || tag.String() == "mul" || tag.String() == "zxx" {
		return "", fail("invalid_locale", "Select a natural target language.")
	}
	if base.String() == "und" {
		return "", fail("invalid_locale", "A target language is required.")
	}
	if base.String() == "zh" && !strings.Contains(strings.ToLower(raw), "-hans") && !strings.Contains(strings.ToLower(raw), "-hant") {
		region, _ := tag.Region()
		switch region.String() {
		case "TW", "HK", "MO":
			return "zh-Hant", nil
		default:
			return "zh-Hans", nil
		}
	}
	return tag.String(), nil
}
func NeutralLocale(locale string) string {
	tag, e := language.Parse(locale)
	if e != nil {
		return locale
	}
	base, _ := tag.Base()
	script, confidence := tag.Script()
	if confidence != language.No && (base.String() == "zh" || base.String() == "sr" || strings.Contains(locale, "-"+script.String())) {
		return base.String() + "-" + script.String()
	}
	return base.String()
}
func SameLanguage(source, target string) bool {
	if source == "und" || source == "mul" {
		return false
	}
	if source == "zxx" {
		return true
	}
	a, e := Locale(source)
	if e != nil {
		return false
	}
	b, e := Locale(target)
	if e != nil {
		return false
	}
	if NeutralLocale(a) != NeutralLocale(b) {
		return false
	}
	at, _ := language.Parse(a)
	bt, _ := language.Parse(b)
	ar, ac := at.Region()
	br, bc := bt.Region()
	return ac != language.Exact || bc != language.Exact || ar == br
}
func Hash(text string) string { d := sha256.Sum256([]byte(text)); return hex.EncodeToString(d[:]) }
func id() string              { var b [16]byte; _, _ = rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func now() int64              { return time.Now().UnixMilli() }
func decode[T any](raw json.RawMessage) (T, error) {
	var v T
	err := json.Unmarshal(raw, &v)
	if err != nil {
		return v, fail("invalid_request", "Invalid operation payload.")
	}
	return v, nil
}

// Metadata holds a single Stash source. Only scene submissions expand linked tags.
type Metadata struct {
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Tags        []Metadata `json:"tags"`
	ID          string     `json:"id"`
	Code        string     `json:"code"`
	Title       string     `json:"title"`
	Details     string     `json:"details"`
}

type Scene = Metadata

func (s Metadata) Text(field string) string {
	if field == "name" {
		return s.Name
	}
	if field == "description" {
		return s.Description
	}
	if field == "title" {
		return s.Title
	}
	return s.Details
}

type Host interface {
	Scenes(context.Context, []string, json.RawMessage) ([]Scene, error)
	Schedule(context.Context, string) (string, error)
	Job(context.Context, string) (string, string, error)
	Enabled(context.Context) (bool, error)
}
type Key struct {
	Entity string `json:"entity_id"`
	Field  string `json:"field"`
	Hash   string `json:"source_hash"`
	Locale string `json:"target_locale"`
}

func (k Key) valid() bool {
	return k.Entity != "" && validField(k.Field) && isTag(k.Entity) == tagField(k.Field) && len(k.Hash) == 64
}

func uniqueIDs(ids []string) []string {
	if ids == nil {
		return nil
	}
	seen := make(map[string]bool, len(ids))
	result := make([]string, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			result = append(result, id)
		}
	}
	return result
}
