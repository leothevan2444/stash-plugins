package translator

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExplicitModelFieldResults(t *testing.T) {
	cases := []struct {
		name, source         string
		value                any
		wantText, wantLocale string
		unchanged, invalid   bool
	}{
		{"translation", "A quiet afternoon.", map[string]any{"source_locale": "en", "result": "translated", "text": "一个宁静的午后。"}, "一个宁静的午后。", "en", false, false},
		{"same language", "原始标题", map[string]any{"source_locale": "zh-CN", "result": "already_target_language"}, "原始标题", "zh-Hans", true, false},
		{"name across languages", "BEAUTY VENUS Ⅷ", map[string]any{"source_locale": "en", "result": "preserve_original"}, "BEAUTY VENUS Ⅷ", "en", true, false},
		{"identifier", "TEST-003", map[string]any{"source_locale": "zxx", "result": "preserve_original"}, "TEST-003", "zxx", true, false},
		{"unknown language preserved", "Original label", map[string]any{"source_locale": "und", "result": "preserve_original"}, "Original label", "und", true, false},
		{"ignore model echo", "  Original\nlabel  ", map[string]any{"source_locale": "en", "result": "preserve_original", "text": "Changed echo"}, "  Original\nlabel  ", "en", true, false},
		{"model decides preservation", "An ordinary descriptive sentence.", map[string]any{"source_locale": "en", "result": "preserve_original"}, "An ordinary descriptive sentence.", "en", true, false},
		{"invalid detection retains translation", "Source", map[string]any{"source_locale": false, "result": "translated", "text": "译文"}, "译文", "und", false, false},
		{"wrong target language", "English", map[string]any{"source_locale": "en", "result": "already_target_language"}, "", "en", false, true},
		{"unknown is not target language", "Source", map[string]any{"source_locale": "und", "result": "already_target_language"}, "", "und", false, true},
		{"nonlinguistic is not target language", "TEST-003", map[string]any{"source_locale": "zxx", "result": "already_target_language"}, "", "zxx", false, true},
		{"empty translation", "Source", map[string]any{"source_locale": "en", "result": "translated", "text": " \n "}, "", "en", false, true},
		{"missing translation", "Source", map[string]any{"source_locale": "en", "result": "translated"}, "", "en", false, true},
		{"unsupported result", "Source", map[string]any{"source_locale": "en", "result": "skipped"}, "", "en", false, true},
		{"old boolean alone", "Source", map[string]any{"source_locale": "en", "translated": false}, "", "und", false, true},
		{"missing result", "Source", map[string]any{"source_locale": "en", "text": "Text"}, "", "und", false, true},
		{"null result", "Source", map[string]any{"source_locale": "en", "result": nil}, "", "und", false, true},
		{"malformed result", "Source", map[string]any{"source_locale": "en", "result": true}, "", "und", false, true},
		{"missing field", "Source", nil, "", "und", false, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app, _, calls := setup(t, func(map[string]string, int) (any, int) {
				if tc.value == nil {
					return map[string]any{}, 200
				}
				return map[string]any{"title": tc.value}, 200
			})
			config, _ := app.Config()
			fields, err := callModel(context.Background(), config, "", "zh-Hans", map[string]string{"title": tc.source})
			if err != nil {
				t.Fatal(err)
			}
			got := fields["title"]
			if (got.Err != nil) != tc.invalid || got.Locale != tc.wantLocale {
				t.Fatalf("result: %+v", got)
			}
			if tc.invalid {
				if _, retryable := publicError(got.Err); !retryable {
					t.Fatal("malformed result should use field retry budget")
				}
			} else if got.Text != tc.wantText || got.Unchanged != tc.unchanged {
				t.Fatalf("result: %+v", got)
			}
			if calls.Load() != 1 {
				t.Fatal("plugin bypassed model classification")
			}
		})
	}
}

func TestPreservedNameSucceedsAndIsNotResentOnPartialRetry(t *testing.T) {
	app, host, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 1 {
			return map[string]any{"title": map[string]any{"source_locale": "en", "result": "preserve_original", "text": "Incorrect echo"}, "details": map[string]any{"result": "translated"}}, 200
		}
		if _, ok := fields["title"]; ok {
			t.Error("preserved title resent")
		}
		return translated(fields, n)
	})
	source := Scene{ID: "1", Title: "BEAUTY VENUS Ⅷ", Details: "Synthetic details"}
	host.change(source)
	ctx := context.Background()
	scope := Submit{IDs: []string{"1"}, Fields: []string{"title", "details"}, Locale: "zh-Hans"}
	if _, err := app.Submit(ctx, scope); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM items WHERE state='succeeded'`) != 2 {
		t.Fatal("preservation/partial retry failed")
	}
	if scalar(t, app, `SELECT count(*) FROM translations WHERE field='title' AND locale='zh-Hans' AND unchanged=1 AND text=''`) != 1 {
		t.Fatal("exact-original marker not cached")
	}
	result, err := app.Lookup(ctx, []Key{{Entity: "scene:1", Field: "title", Hash: Hash(source.Title), Locale: "zh-Hans"}})
	if err != nil {
		t.Fatal(err)
	}
	entry := result.([]map[string]any)[0]
	if entry["state"] != "ready" || entry["unchanged"] != true {
		t.Fatalf("lookup: %+v", entry)
	}
	if _, err = app.Submit(ctx, scope); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if calls.Load() != 2 {
		t.Fatal("valid preservation cache triggered new provider work")
	}
	preview, err := app.LibraryBegin(ctx, Submit{Fields: scope.Fields, Locale: scope.Locale})
	if err != nil {
		t.Fatal(err)
	}
	plan := preview.(map[string]any)["plan"].(LibraryPlan)
	for range 5 {
		if plan.Phase == "ready" {
			break
		}
		if _, err = app.libraryStep(ctx); err != nil {
			t.Fatal(err)
		}
		plan, _ = app.libraryStatus(plan.ID)
	}
	if plan.Phase != "ready" || plan.Cached != 2 || plan.Missing != 0 {
		t.Fatalf("library cache summary: %+v", plan)
	}
}

func TestModelResultInstructionsKeepRequestInputAndRefusalHandling(t *testing.T) {
	var answer string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct{ Role, Content string } `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if len(request.Messages) != 3 {
			t.Errorf("messages: %+v", request.Messages)
		} else {
			if request.Messages[0].Role != "system" || !strings.Contains(request.Messages[0].Content, "preserve_original") || !strings.Contains(request.Messages[0].Content, "entire field") {
				t.Error("missing result instructions")
			}
			if request.Messages[1].Role != "system" || !strings.Contains(request.Messages[1].Content, "Keep series names.") {
				t.Error("custom requirements lost")
			}
			var input map[string]json.RawMessage
			json.Unmarshal([]byte(request.Messages[2].Content), &input)
			if len(input) != 2 || string(input["target_language"]) != `"zh-Hans"` || string(input["fields"]) != `{"title":"BEAUTY VENUS Ⅷ"}` {
				t.Errorf("user input changed: %s", request.Messages[2].Content)
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"refusal": "Synthetic refusal", "content": answer}}}})
	}))
	defer server.Close()
	config := DefaultConfig()
	config.BaseURL = server.URL
	config.Model = "synthetic"
	config.Prompt = "Keep series names."
	answer = `{"title":{"source_locale":"en","result":"preserve_original"}}`
	if _, err := callModel(context.Background(), config, "", "zh-Hans", map[string]string{"title": "BEAUTY VENUS Ⅷ"}); err == nil || !strings.Contains(err.Error(), "declined") {
		t.Fatal("refusal accepted as successful preservation", err)
	}
}
