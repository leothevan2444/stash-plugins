package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type fakeHost struct {
	mu                 sync.Mutex
	scenes             map[string]Scene
	tags               map[string]Scene
	scheduled          int
	jobs, descriptions map[string]string
}

func newHost() *fakeHost {
	return &fakeHost{scenes: map[string]Scene{"1": {ID: "1", Title: "日本語 ABP-123", Details: "説明\n第二段落"}}, jobs: map[string]string{}, descriptions: map[string]string{}}
}
func (h *fakeHost) Scenes(_ context.Context, ids []string, _ json.RawMessage) ([]Scene, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := []Scene{}
	if len(ids) == 0 {
		for _, s := range h.scenes {
			out = append(out, s)
		}
	} else {
		for _, id := range ids {
			if s, ok := h.scenes[id]; ok {
				out = append(out, s)
			}
		}
	}
	return out, nil
}
func (h *fakeHost) Schedule(_ context.Context, token string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.scheduled++
	id := fmt.Sprint(h.scheduled)
	h.jobs[id] = "READY"
	h.descriptions[id] = "Running plugin task: Metadata Translator " + token
	return id, nil
}
func (h *fakeHost) Job(_ context.Context, id string) (string, string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.jobs[id] == "" {
		return "MISSING", "", nil
	}
	return h.jobs[id], h.descriptions[id], nil
}
func (h *fakeHost) Enabled(context.Context) (bool, error) { return true, nil }
func (h *fakeHost) change(s Scene)                        { h.mu.Lock(); defer h.mu.Unlock(); h.scenes[s.ID] = s }
func translated(fields map[string]string, _ int) (any, int) {
	out := map[string]any{}
	for f, v := range fields {
		out[f] = map[string]any{"source_locale": "ja", "result": "translated", "text": "English " + v}
	}
	return out, 200
}
func setup(t *testing.T, handler func(map[string]string, int) (any, int)) (*App, *fakeHost, *atomic.Int32) {
	t.Helper()
	h := newHost()
	var count atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			w.WriteHeader(400)
			return
		}
		var data struct {
			Fields map[string]string `json:"fields"`
		}
		json.Unmarshal([]byte(body.Messages[len(body.Messages)-1].Content), &data)
		result, status := handler(data.Fields, int(count.Add(1)))
		if status != 200 {
			w.WriteHeader(status)
			return
		}
		content, _ := json.Marshal(result)
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"content": string(content)}}}})
	}))
	t.Cleanup(server.Close)
	a, e := Open(t.TempDir(), h)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(a.Close)
	c := DefaultConfig()
	c.TagFields = nil
	c.BaseURL = server.URL + "/v1"
	c.Model = "test"
	c.Timeout = 5
	raw, _ := json.Marshal(map[string]any{"config": c})
	if _, e = a.SaveSettings(raw); e != nil {
		t.Fatal(e)
	}
	return a, h, &count
}
func submit(t *testing.T, a *App, force bool) string {
	t.Helper()
	v, e := a.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en", Force: force})
	if e != nil {
		t.Fatal(e)
	}
	return v.(map[string]any)["job_id"].(string)
}
func drain(t *testing.T, a *App) {
	t.Helper()
	for i := 0; i < 10; i++ {
		var token, job string
		if a.DB.QueryRow(`SELECT token,job_id FROM worker`).Scan(&token, &job) != nil {
			return
		}
		h := a.Host.(*fakeHost)
		h.mu.Lock()
		h.jobs[job] = "RUNNING"
		h.mu.Unlock()
		if _, e := a.Worker(context.Background(), token); e != nil {
			t.Fatal(e)
		}
		h.mu.Lock()
		h.jobs[job] = "FINISHED"
		h.mu.Unlock()
	}
	t.Fatal("worker did not drain")
}
func scalar(t *testing.T, a *App, q string, args ...any) int {
	t.Helper()
	var n int
	if e := a.DB.QueryRow(q, args...).Scan(&n); e != nil {
		t.Fatal(e)
	}
	return n
}
func TestLocaleAndHash(t *testing.T) {
	for input, want := range map[string]string{"zh_CN": "zh-Hans", "zh-TW": "zh-Hant", "zh-Hant-HK": "zh-Hant-HK", "en-us": "en-US", "ja": "ja"} {
		got, e := Locale(input)
		if e != nil || got != want {
			t.Fatalf("%s: %s %v", input, got, e)
		}
	}
	if SameLanguage("zh-Hans", "zh-Hant") || SameLanguage("und", "en") || !SameLanguage("zxx", "en") {
		t.Fatal("language matching")
	}
	if Hash("abc") != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" || Hash("x ") == Hash("x") {
		t.Fatal("hash")
	}
}
func TestDedupPersistenceAndOriginals(t *testing.T) {
	a, h, calls := setup(t, translated)
	for i := 0; i < 4; i++ {
		submit(t, a, false)
	}
	if h.scheduled != 1 {
		t.Fatalf("scheduled %d", h.scheduled)
	}
	drain(t, a)
	if calls.Load() != 1 || scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("dedup")
	}
	submit(t, a, false)
	drain(t, a)
	if calls.Load() != 1 {
		t.Fatal("cache missed")
	}
	if h.scenes["1"].Title != "日本語 ABP-123" {
		t.Fatal("original changed")
	}
	b, e := Open(a.Dir, h)
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	if scalar(t, b, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("not persisted")
	}
}
func TestConcurrentProcessesReserveOneWorker(t *testing.T) {
	a, h, _ := setup(t, translated)
	var wg sync.WaitGroup
	errs := make(chan error, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, e := Open(a.Dir, h)
			if e == nil {
				defer b.Close()
				_, e = b.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en"})
			}
			errs <- e
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		if e != nil {
			t.Fatal(e)
		}
	}
	if h.scheduled != 1 {
		t.Fatalf("duplicate workers: %d", h.scheduled)
	}
	drain(t, a)
}
func TestPartialResultRetriesOnlyFailedField(t *testing.T) {
	a, _, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n > 1 {
			if _, ok := fields["title"]; ok {
				t.Error("valid title resent")
			}
		}
		result, _ := translated(fields, n)
		if n == 1 {
			result.(map[string]any)["details"] = map[string]string{"text": "invalid"}
		}
		return result, 200
	})
	submit(t, a, false)
	drain(t, a)
	if calls.Load() != 2 || scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("partial retry")
	}
}
func TestNoOpAndUnknownDetection(t *testing.T) {
	for _, unknown := range []bool{false, true} {
		t.Run(fmt.Sprint(unknown), func(t *testing.T) {
			a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
				out := map[string]any{}
				for f := range fields {
					lang := "en"
					if unknown {
						lang = "bad language!"
					}
					result := "already_target_language"
					if unknown {
						result = "translated"
					}
					out[f] = map[string]any{"source_locale": lang, "result": result, "text": "Model echo"}
				}
				return out, 200
			})
			submit(t, a, false)
			drain(t, a)
			q := `SELECT count(*) FROM translations WHERE unchanged=1 AND text=''`
			if unknown {
				q = `SELECT count(*) FROM sources WHERE locale='und'`
			}
			if scalar(t, a, q) != 2 {
				t.Fatal("detection/no-op")
			}
		})
	}
}
func TestFailedRetranslationKeepsOld(t *testing.T) {
	a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		if n > 1 {
			return nil, 401
		}
		return translated(fields, n)
	})
	submit(t, a, false)
	drain(t, a)
	submit(t, a, true)
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM translations`) != 2 || scalar(t, a, `SELECT count(*) FROM items WHERE state='failed'`) != 2 {
		t.Fatal("old translation lost")
	}
}
func TestSourceChangeDuringRequest(t *testing.T) {
	var h *fakeHost
	a, host, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		h.change(Scene{ID: "1", Title: "changed", Details: "different"})
		return translated(fields, n)
	})
	h = host
	submit(t, a, false)
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM translations`) != 0 || scalar(t, a, `SELECT count(*) FROM items WHERE state='stale'`) != 2 {
		t.Fatal("stale accepted")
	}
}
func TestRunningDeleteAndCancel(t *testing.T) {
	for _, op := range []string{"delete", "cancel"} {
		t.Run(op, func(t *testing.T) {
			started, release := make(chan struct{}), make(chan struct{})
			a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
				close(started)
				<-release
				return translated(fields, n)
			})
			job := submit(t, a, false)
			var token string
			a.DB.QueryRow(`SELECT token FROM worker`).Scan(&token)
			done := make(chan error, 1)
			go func() { _, e := a.Worker(context.Background(), token); done <- e }()
			<-started
			if op == "cancel" {
				if _, e := a.Cancel(context.Background(), job); e != nil {
					t.Fatal(e)
				}
			} else {
				keys := []Key{{"scene:1", "title", Hash("日本語 ABP-123"), "en"}, {"scene:1", "details", Hash("説明\n第二段落"), "en"}}
				if _, e := a.Delete(context.Background(), keys); e != nil {
					t.Fatal(e)
				}
			}
			close(release)
			if e := <-done; e != nil {
				t.Fatal(e)
			}
			if scalar(t, a, `SELECT count(*) FROM translations`) != 0 {
				t.Fatal("work resurrected")
			}
			if op == "delete" {
				result, e := a.Lookup(context.Background(), []Key{{"scene:1", "title", Hash("日本語 ABP-123"), "en"}})
				if e != nil || result.([]map[string]any)[0]["state"] != "missing" {
					t.Fatal("deleted cache cannot be recreated")
				}
			}
		})
	}
}
func TestRecoveryBudgetAndNativeCancellation(t *testing.T) {
	a, h, _ := setup(t, translated)
	submit(t, a, false)
	var token, job string
	a.DB.QueryRow(`SELECT token,job_id FROM worker`).Scan(&token, &job)
	a.DB.Exec(`UPDATE items SET state='running',attempts=3,owner=?`, token)
	a.DB.Exec(`UPDATE worker SET expires=0`)
	h.mu.Lock()
	h.jobs[job] = "FINISHED"
	h.mu.Unlock()
	a.Kick(context.Background())
	if scalar(t, a, `SELECT count(*) FROM items WHERE state='failed'`) != 2 {
		t.Fatal("retry budget reset")
	}
	b, h2, _ := setup(t, translated)
	submit(t, b, false)
	b.DB.QueryRow(`SELECT job_id FROM worker`).Scan(&job)
	h2.mu.Lock()
	h2.jobs[job] = "CANCELLED"
	h2.mu.Unlock()
	b.Kick(context.Background())
	if scalar(t, b, `SELECT count(*) FROM jobs WHERE state='cancelled'`) != 1 {
		t.Fatal("native cancellation lost")
	}
}
func TestSecretPermissionsAndURLIndependentKey(t *testing.T) {
	a, _, _ := setup(t, translated)
	c, _ := a.Config()
	raw, _ := json.Marshal(map[string]any{"config": c, "api_key": "unique-secret"})
	result, e := a.SaveSettings(raw)
	if e != nil {
		t.Fatal(e)
	}
	b, _ := json.Marshal(result)
	if strings.Contains(string(b), "unique-secret") || a.secret() != "unique-secret" {
		t.Fatal("secret exposed")
	}
	var authorized atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorized.Store(r.Header.Get("Authorization") == "Bearer unique-secret")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"content": `{"title":{"source_locale":"ja","result":"translated","text":"English synthetic title"}}`}}}})
	}))
	defer server.Close()
	c.BaseURL = server.URL + "/v1"
	raw, _ = json.Marshal(map[string]any{"config": c})
	result, e = a.SaveSettings(raw)
	if e != nil || a.secret() != "unique-secret" || result.(map[string]any)["key_configured"] != true {
		t.Fatal("changing the URL lost the configured key")
	}
	if _, e = callModel(context.Background(), c, a.secret(), "en", map[string]string{"title": "Synthetic title"}); e != nil || !authorized.Load() {
		t.Fatal("the saved key was not used with the new URL", e)
	}
	data, e := os.ReadFile(filepath.Join(a.Dir, "secrets.json"))
	var stored map[string]json.RawMessage
	if e != nil || json.Unmarshal(data, &stored) != nil || len(stored) != 1 || stored["api_key"] == nil {
		t.Fatal("credential storage must contain only the API key")
	}
	for _, name := range []string{"translations.sqlite", "secrets.json"} {
		info, e := os.Stat(filepath.Join(a.Dir, name))
		if e != nil || info.Mode().Perm() != 0600 {
			t.Fatal("file permission", e)
		}
	}
}
func TestPreviewSnapshotAndCleanupRecheck(t *testing.T) {
	a, h, _ := setup(t, translated)
	v, e := a.Preview(context.Background(), Submit{Locale: "en"})
	if e != nil {
		t.Fatal(e)
	}
	h.change(Scene{ID: "2", Title: "new"})
	_, e = a.Submit(context.Background(), Submit{Plan: v.(map[string]any)["plan_id"].(string)})
	if e != nil {
		t.Fatal(e)
	}
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM sources WHERE entity='scene:2'`) != 0 {
		t.Fatal("batch drift")
	}
	original := h.scenes["1"]
	h.change(Scene{ID: "1", Title: "changed", Details: "changed"})
	plan, e := a.CleanupPreview(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	h.change(original)
	if _, e = a.Cleanup(context.Background(), plan.(map[string]any)["plan_id"].(string)); e != nil {
		t.Fatal(e)
	}
	if scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("restored source removed")
	}
}

func TestManualRetryPreservesSuccessfulFieldsAndHistory(t *testing.T) {
	a, h, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		result, _ := translated(fields, n)
		if n == 1 {
			result.(map[string]any)["details"] = map[string]string{"text": "invalid"}
		} else if _, ok := fields["title"]; ok {
			t.Error("manual retry resent a successful title")
		}
		return result, 200
	})
	c, _ := a.Config()
	c.Retries = 0
	raw, _ := json.Marshal(map[string]any{"config": c})
	a.SaveSettings(raw)
	job := submit(t, a, false)
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM jobs WHERE state='failed'`) != 1 {
		t.Fatal("failed state was not persisted")
	}
	if _, e := a.Retry(context.Background(), job); e != nil {
		t.Fatal(e)
	}
	drain(t, a)
	if calls.Load() != 2 || scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("manual retry")
	}
	// Cancelling a later native worker must not alter terminal history.
	h.change(Scene{ID: "1", Title: "new title", Details: "new details"})
	submit(t, a, false)
	var native string
	a.DB.QueryRow(`SELECT job_id FROM worker`).Scan(&native)
	h.mu.Lock()
	h.jobs[native] = "CANCELLED"
	h.mu.Unlock()
	a.Kick(context.Background())
	if scalar(t, a, `SELECT count(*) FROM jobs WHERE state='succeeded'`) != 1 || scalar(t, a, `SELECT count(*) FROM jobs WHERE state='failed'`) != 1 {
		t.Fatal("native cancellation rewrote history")
	}
}
func TestCachedTranslateAfterFailedRetranslateIsSuccessful(t *testing.T) {
	a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		if n > 1 {
			return nil, 401
		}
		return translated(fields, n)
	})
	submit(t, a, false)
	drain(t, a)
	submit(t, a, true)
	drain(t, a)
	job := submit(t, a, false)
	var state string
	if e := a.DB.QueryRow(`SELECT state FROM jobs WHERE id=?`, job).Scan(&state); e != nil || state != "succeeded" {
		t.Fatal("valid cached result inherited failed retranslation", state, e)
	}
}
func TestProductCodeCannotDisappear(t *testing.T) {
	a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		out, _ := translated(fields, n)
		for _, v := range out.(map[string]any) {
			v.(map[string]any)["text"] = "Code was omitted"
		}
		return out, 200
	})
	c, _ := a.Config()
	c.Retries = 0
	raw, _ := json.Marshal(map[string]any{"config": c})
	a.SaveSettings(raw)
	submit(t, a, false)
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM translations WHERE field='title'`) != 0 {
		t.Fatal("code omission was accepted")
	}
}

func TestPaginatedManagementAndLanguageFilter(t *testing.T) {
	a, _, _ := setup(t, translated)
	submit(t, a, false)
	drain(t, a)
	result, e := a.Translations(PageOptions{Page: 1, Size: 1})
	if e != nil {
		t.Fatal(e)
	}
	page := result.(map[string]any)
	if page["total"] != 2 || len(page["items"].([]map[string]any)) != 1 {
		t.Fatal("pagination", page)
	}
	result, e = a.Translations(PageOptions{Page: 1, Size: 50, Locale: "zh-Hant"})
	if e != nil || result.(map[string]any)["total"] != 0 {
		t.Fatal("language filter", result, e)
	}
	result, e = a.Translations(PageOptions{Page: 1, Size: 50, Query: "日本語", Entity: "1"})
	if e != nil || result.(map[string]any)["total"] != 1 {
		t.Fatal("text search", result, e)
	}
	for _, value := range []string{"UND", "MUL", "ZXX"} {
		if _, e := Locale(value); e == nil {
			t.Fatal("non-language target accepted", value)
		}
	}
}

func TestLanguageSelectionDefaultsAndPersistence(t *testing.T) {
	a, err := Open(t.TempDir(), newHost())
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	c, err := a.Config()
	if err != nil || c.Language != "interface" || !c.Auto {
		t.Fatalf("unexpected defaults: %+v, %v", c, err)
	}
	c.Language = "zh-TW"
	c.Auto = false
	raw, _ := json.Marshal(map[string]any{"config": c})
	if _, err = a.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	saved, err := a.Config()
	if err != nil || saved.Language != "zh-TW" || saved.Auto {
		t.Fatalf("selection was not preserved: %+v, %v", saved, err)
	}
	var values map[string]any
	raw, _ = json.Marshal(saved)
	json.Unmarshal(raw, &values)
	for _, removed := range []string{"follow_ui", "target"} {
		if _, exists := values[removed]; exists {
			t.Fatalf("obsolete configuration field: %s", removed)
		}
	}
	for _, invalid := range []string{"", "bad language", "und", "mul", "zxx"} {
		c.Language = invalid
		if c.Validate() == nil {
			t.Fatalf("invalid language accepted: %q", invalid)
		}
	}
}

func TestAutomaticSubmissionWaitsForProvider(t *testing.T) {
	a, err := Open(t.TempDir(), newHost())
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	_, err = a.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en", Automatic: true})
	if fault, ok := err.(*Fault); !ok || fault.Code != "not_configured" {
		t.Fatalf("expected missing provider error, got %v", err)
	}
	if scalar(t, a, `SELECT count(*) FROM jobs`) != 0 {
		t.Fatal("unconfigured on-demand submission created a task")
	}
}

func TestConfiguredFieldsAndFrozenPreview(t *testing.T) {
	a, _, calls := setup(t, translated)
	c, err := a.Config()
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Fields) != 2 {
		t.Fatal("default translation fields must include title and details")
	}
	save := func(fields []string) {
		t.Helper()
		c.Fields = fields
		raw, _ := json.Marshal(map[string]any{"config": c})
		if _, err := a.SaveSettings(raw); err != nil {
			t.Fatal(err)
		}
	}
	save([]string{"title"})
	preview, err := a.Preview(context.Background(), Submit{IDs: []string{"1"}, Locale: "en"})
	if err != nil {
		t.Fatal(err)
	}
	plan := preview.(map[string]any)
	fields := plan["fields"].([]string)
	if len(fields) != 1 || fields[0] != "title" {
		t.Fatalf("preview did not use configured fields: %v", fields)
	}
	save([]string{"details"})
	if _, err = a.Submit(context.Background(), Submit{Plan: plan["plan_id"].(string)}); err != nil {
		t.Fatal(err)
	}
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM translations WHERE field='title'`) != 1 || scalar(t, a, `SELECT count(*) FROM translations WHERE field='details'`) != 0 {
		t.Fatal("changing preferences modified the frozen preview")
	}
	submit(t, a, false)
	drain(t, a)
	if scalar(t, a, `SELECT count(*) FROM translations WHERE field='details'`) != 1 || calls.Load() != 2 {
		t.Fatal("new submissions did not use the updated field preference")
	}
	for _, fields := range [][]string{nil, {}, {"performers"}} {
		c.Fields = fields
		if c.Validate() == nil {
			t.Fatalf("invalid field selection accepted: %v", fields)
		}
	}
	c.Fields = []string{"details", "title", "title"}
	if err = c.Validate(); err != nil || len(c.Fields) != 2 || c.Fields[0] != "title" || c.Fields[1] != "details" {
		t.Fatal("field preferences were not normalized")
	}
}

func TestMissingAndUnknownModelBehavior(t *testing.T) {
	t.Run("missing model", func(t *testing.T) {
		a, _, calls := setup(t, translated)
		c, _ := a.Config()
		c.Model = ""
		raw, _ := json.Marshal(map[string]any{"config": c})
		if _, err := a.SaveSettings(raw); err != nil {
			t.Fatal(err)
		}
		_, err := a.Handle(context.Background(), Request{Version: 1, Operation: "settings.test"})
		if fault, ok := err.(*Fault); !ok || fault.Code != "not_configured" {
			t.Fatalf("connection test should reject a missing model: %v", err)
		}
		for _, automatic := range []bool{false, true} {
			_, err = a.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en", Automatic: automatic})
			if fault, ok := err.(*Fault); !ok || fault.Code != "not_configured" {
				t.Fatalf("submission should reject a missing model: %v", err)
			}
		}
		if _, err = a.Preview(context.Background(), Submit{IDs: []string{"1"}, Locale: "en"}); err != nil {
			t.Fatal("scope preview should remain available", err)
		}
		if calls.Load() != 0 || scalar(t, a, `SELECT count(*) FROM jobs WHERE state!='draft'`) != 0 {
			t.Fatal("missing model must not dispatch requests or translation jobs")
		}
	})
	t.Run("unknown model rejected by provider", func(t *testing.T) {
		a, host, calls := setup(t, func(map[string]string, int) (any, int) { return nil, http.StatusNotFound })
		c, _ := a.Config()
		c.Model = "nonexistent-model"
		raw, _ := json.Marshal(map[string]any{"config": c})
		if _, err := a.SaveSettings(raw); err != nil || calls.Load() != 0 {
			t.Fatal("saving a model name should not call the provider", err)
		}
		host.change(Scene{ID: "2", Title: "Second synthetic title", Details: "Second synthetic description"})
		result, err := a.Submit(context.Background(), Submit{IDs: []string{"1", "2"}, Locale: "en"})
		if err != nil {
			t.Fatal(err)
		}
		job := result.(map[string]any)["job_id"].(string)
		drain(t, a)
		items, err := a.JobItems(job)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items.([]map[string]any) {
			if item["state"] != "failed" || item["attempts"] != 1 || !strings.Contains(item["error"].(string), "HTTP 404") {
				t.Fatal("a rejected model should fail without automatic retry", item)
			}
		}
		if calls.Load() != 2 {
			t.Fatal("each scene should fail once without pausing the remaining queue")
		}
	})
	t.Run("connection test makes one attempt", func(t *testing.T) {
		a, _, calls := setup(t, func(map[string]string, int) (any, int) { return nil, http.StatusServiceUnavailable })
		_, err := a.Handle(context.Background(), Request{Version: 1, Operation: "settings.test"})
		if fault, ok := err.(*Fault); !ok || fault.Code != "provider_http" || !fault.Retryable || calls.Load() != 1 {
			t.Fatalf("connection testing should report the first provider failure: %v", err)
		}
	})
}

func TestWorkerRecognizesNativeQueueDescriptions(t *testing.T) {
	for _, prefix := range []string{"Metadata Translator ", "Running plugin task: Metadata Translator "} {
		t.Run(prefix, func(t *testing.T) {
			app, host, _ := setup(t, translated)
			submit(t, app, false)
			var token, job string
			if err := app.DB.QueryRow(`SELECT token,job_id FROM worker WHERE id=1`).Scan(&token, &job); err != nil {
				t.Fatal(err)
			}
			host.mu.Lock()
			host.descriptions[job] = prefix + token
			host.mu.Unlock()
			if warning := app.Kick(context.Background()); warning != "" {
				t.Fatal(warning)
			}
			if host.scheduled != 1 {
				t.Fatalf("native task description scheduled duplicate workers: %d", host.scheduled)
			}
		})
	}
}

func TestPendingJobCountIsIndependentOfPage(t *testing.T) {
	app, _, _ := setup(t, translated)
	submit(t, app, false)
	result, err := app.Jobs(context.Background(), PageOptions{Page: 2, Size: 1})
	if err != nil {
		t.Fatal(err)
	}
	page := result.(map[string]any)
	if len(page["items"].([]map[string]any)) != 0 || page["pending_jobs"] != 1 {
		t.Fatalf("missing cross-page pending count: %v", page)
	}
	drain(t, app)
	result, err = app.Jobs(context.Background(), PageOptions{Page: 2, Size: 1})
	if err != nil || result.(map[string]any)["pending_jobs"] != 0 {
		t.Fatalf("completed work still pending: %v %v", result, err)
	}
}

func TestExplicitTranslationRetriesFailedGenerationWithoutLosingHistory(t *testing.T) {
	app, _, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 1 {
			return nil, 400
		}
		return translated(fields, n)
	})
	first := submit(t, app, false)
	drain(t, app)
	second := submit(t, app, false)
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("explicit translation reused a terminal failure instead of calling the provider")
	}
	for _, tc := range []struct{ id, state string }{{first, "failed"}, {second, "succeeded"}} {
		items, err := app.JobItems(tc.id)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items.([]map[string]any) {
			if item["state"] != tc.state {
				t.Fatalf("history mutated: %v", item)
			}
		}
	}
	third := submit(t, app, false)
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM job_items WHERE job=?`, third) != 2 {
		t.Fatal("successful translations were unnecessarily regenerated")
	}
}

func TestAutomaticSubmissionCanRetryTerminalFailure(t *testing.T) {
	app, _, calls := setup(t, func(map[string]string, int) (any, int) { return nil, 400 })
	submit(t, app, false)
	drain(t, app)
	if _, err := app.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en", Automatic: true}); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM items`) != 4 {
		t.Fatal("new automatic submission did not retry terminal failure")
	}
}

func TestExplicitTranslationRetriesOnlyFailedSibling(t *testing.T) {
	app, _, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		out, _ := translated(fields, n)
		if n == 1 {
			out.(map[string]any)["details"] = map[string]string{"text": "invalid"}
		} else if _, ok := fields["title"]; ok {
			t.Error("successful title resent")
		}
		return out, 200
	})
	cfg, _ := app.Config()
	cfg.Retries = 0
	raw, _ := json.Marshal(map[string]any{"config": cfg})
	if _, err := app.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	submit(t, app, false)
	drain(t, app)
	submit(t, app, false)
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("failed sibling was not retried")
	}
}

func TestBatchConfirmationRetriesFailedFields(t *testing.T) {
	app, _, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 1 {
			return nil, 400
		}
		return translated(fields, n)
	})
	submit(t, app, false)
	drain(t, app)
	preview, err := app.Preview(context.Background(), Submit{IDs: []string{"1"}, Locale: "en"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.Submit(context.Background(), Submit{Plan: preview.(map[string]any)["plan_id"].(string)}); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("batch confirmation reused failed fields")
	}
}

func TestTranslationReceiptsAndLookupExposeWorkAlongsideCachedText(t *testing.T) {
	for _, tc := range []struct {
		name          string
		cached, force bool
	}{{"new translation", false, false}, {"new forced translation", false, true}, {"cached forced translation", true, true}, {"cached normal translation", true, false}} {
		t.Run(tc.name, func(t *testing.T) {
			app, host, calls := setup(t, translated)
			if tc.cached {
				submit(t, app, false)
				drain(t, app)
			}
			result, err := app.Submit(context.Background(), Submit{IDs: []string{"1"}, Locale: "en", Force: tc.force})
			if err != nil {
				t.Fatal(err)
			}
			expected := 2
			if tc.cached && !tc.force {
				expected = 0
			}
			if len(result.(map[string]any)["pending_keys"].([]Key)) != expected {
				t.Fatal("incorrect receipt", result)
			}
			key := Key{Entity: "scene:1", Field: "title", Hash: Hash(host.scenes["1"].Title), Locale: "en"}
			found, err := app.Lookup(context.Background(), []Key{key})
			if err != nil {
				t.Fatal(err)
			}
			field := found.([]map[string]any)[0]
			if tc.cached {
				if field["state"] != "ready" || field["text"] == "" {
					t.Fatal("cached translation was hidden", field)
				}
			} else if field["state"] != "queued" {
				t.Fatal(field)
			}
			if expected > 0 && field["work_state"] != "queued" {
				t.Fatal("work masked by cache", field)
			}
			drain(t, app)
			expectedCalls := 1
			if tc.cached && tc.force {
				expectedCalls = 2
			}
			if int(calls.Load()) != expectedCalls {
				t.Fatalf("unexpected provider calls: %d", calls.Load())
			}
			found, err = app.Lookup(context.Background(), []Key{key})
			if err != nil || found.([]map[string]any)[0]["work_state"] != "succeeded" {
				t.Fatal(found, err)
			}
		})
	}
}

func TestForcedRequestsShareActiveWorkAndRefreshCompletedCache(t *testing.T) {
	app, host, calls := setup(t, translated)
	submit(t, app, false)
	for range 3 {
		submit(t, app, true)
	}
	if scalar(t, app, `SELECT count(*) FROM items`) != 2 {
		t.Fatal("queued force requests duplicated work")
	}
	drain(t, app)
	submit(t, app, true)
	submit(t, app, true)
	if scalar(t, app, `SELECT count(*) FROM items`) != 4 {
		t.Fatal("cached fields were not refreshed or active work was duplicated")
	}
	key := Key{Entity: "scene:1", Field: "title", Hash: Hash(host.scenes["1"].Title), Locale: "fr"}
	found, err := app.Lookup(context.Background(), []Key{key})
	if err != nil {
		t.Fatal(err)
	}
	work := found.([]map[string]any)[0]["scene_work"].(map[string]int)
	if work["queued"] != 2 {
		t.Fatal("scene work must include other target languages", found)
	}
	if _, err := app.DB.Exec(`UPDATE items SET state='running' WHERE state='queued'`); err != nil {
		t.Fatal(err)
	}
	submit(t, app, true)
	if scalar(t, app, `SELECT count(*) FROM items`) != 4 {
		t.Fatal("running force requests duplicated work")
	}
	if _, err := app.DB.Exec(`UPDATE items SET state='queued' WHERE state='running'`); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if calls.Load() != 2 {
		t.Fatal("expected fresh model request after cached success", calls.Load())
	}
}

func TestCancelTaskKeepsCompletedTranslationAndDiscardsInflightResult(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	a, _, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 2 {
			close(started)
			<-release
		}
		return translated(fields, n)
	})
	ctx := context.Background()
	if _, err := a.Submit(ctx, Submit{IDs: []string{"1"}, Fields: []string{"title"}, Locale: "en"}); err != nil {
		t.Fatal(err)
	}
	drain(t, a)
	job := submit(t, a, false)
	var token string
	a.DB.QueryRow(`SELECT token FROM worker`).Scan(&token)
	done := make(chan error, 1)
	go func() { _, err := a.Worker(ctx, token); done <- err }()
	<-started
	if _, err := a.Cancel(ctx, job); err != nil {
		close(release)
		t.Fatal(err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if scalar(t, a, `SELECT count(*) FROM translations WHERE entity='scene:1' AND field='title'`) != 1 {
		t.Fatal("cancellation removed completed title")
	}
	if scalar(t, a, `SELECT count(*) FROM translations WHERE entity='scene:1' AND field='details'`) != 0 {
		t.Fatal("cancelled in-flight details were saved")
	}
	if scalar(t, a, `SELECT count(*) FROM items WHERE state IN ('queued','running')`) != 0 {
		t.Fatal("cancelled task retained pending fields")
	}
}
