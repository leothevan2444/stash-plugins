package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestRequestParameterValidation(t *testing.T) {
	for _, raw := range []string{"", " \n ", "{}", `{"thinking":{"type":"disabled"},"reasoning_effort":"medium","seed":9007199254740993,"custom":[true,null,0.25]}`} {
		c := DefaultConfig()
		c.Parameters = raw
		if err := c.Validate(); err != nil {
			t.Fatalf("valid parameters rejected: %v", err)
		}
	}
	invalid := []string{"null", "[]", "true", `"text"`, "42", "{", "{} {}"}
	for _, key := range []string{"model", "messages", "stream", "stream_options", "n", "tools", "tool_choice", "parallel_tool_calls", "functions", "function_call", "extra_body", "base_url", "api_key", "headers", "extra_headers"} {
		invalid = append(invalid, fmt.Sprintf(`{%q:null}`, key))
	}
	for _, raw := range invalid {
		c := DefaultConfig()
		c.Parameters = raw
		if err := c.Validate(); err == nil {
			t.Fatalf("invalid parameters accepted: %s", raw)
		}
		c.BaseURL = "http://unused.invalid/v1"
		c.Model = "example"
		if _, err := callModel(context.Background(), c, "", "en", map[string]string{"title": "Example"}); err == nil || !strings.Contains(err.Error(), "Additional request parameters") {
			t.Fatalf("request bypassed validation: %v", err)
		}
	}
}

func TestRequestParametersSharedByConnectionAndWorkers(t *testing.T) {
	a, _, _ := setup(t, translated)
	var posts, lists atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer synthetic-key" {
			t.Error("authentication changed")
		}
		if r.URL.Path == "/v1/models" {
			lists.Add(1)
			raw, _ := io.ReadAll(r.Body)
			if r.Method != "GET" || len(raw) != 0 || r.URL.RawQuery != "" {
				t.Error("body parameters leaked into discovery")
			}
			fmt.Fprint(w, `{"data":[{"id":"test"}]}`)
			return
		}
		posts.Add(1)
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		for key, want := range map[string]string{"model": `"test"`, "stream": "false", "thinking": `{"type":"disabled"}`, "reasoning_effort": `"medium"`, "seed": "9007199254740993", "custom": `[true,null,0.25]`} {
			if string(body[key]) != want {
				t.Errorf("%s changed: %s", key, body[key])
			}
		}
		if len(body) != 7 {
			t.Errorf("unexpected request fields: %d", len(body))
		}
		var messages []struct {
			Content string `json:"content"`
		}
		if err := json.Unmarshal(body["messages"], &messages); err != nil || len(messages) < 2 {
			t.Error("core messages missing")
			w.WriteHeader(400)
			return
		}
		var user struct {
			Fields map[string]string `json:"fields"`
		}
		json.Unmarshal([]byte(messages[len(messages)-1].Content), &user)
		result, _ := translated(user.Fields, 0)
		content, _ := json.Marshal(result)
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"content": string(content), "reasoning_content": "ignored synthetic reasoning"}}}})
	}))
	defer server.Close()
	c, _ := a.Config()
	c.BaseURL = server.URL + "/v1"
	c.Parameters = `{"thinking":{"type":"disabled"},"reasoning_effort":"medium","seed":9007199254740993,"custom":[true,null,0.25]}`
	raw, _ := json.Marshal(map[string]any{"config": c, "api_key": "synthetic-key"})
	if _, err := a.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	saved, _ := a.Config()
	if saved.Parameters != c.Parameters {
		t.Fatal("JSON setting changed on save")
	}
	for _, operation := range []string{"settings.test", "models.list"} {
		if _, err := a.Handle(context.Background(), Request{Version: 1, Operation: operation}); err != nil {
			t.Fatal(err)
		}
	}
	submit(t, a, false)
	drain(t, a)
	if posts.Load() != 2 || lists.Load() != 1 || scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("shared request path did not translate and test")
	}
	c.Parameters = "{}"
	raw, _ = json.Marshal(map[string]any{"config": c})
	if _, err := a.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	if scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("parameter change deleted cached translations")
	}
}

func TestRequestParameterDiagnostics(t *testing.T) {
	for _, tc := range []struct{ param, want string }{
		{"thinking.type", `parameter "thinking"`}, {"thinking[0]", `parameter "thinking"`}, {"private-secret", "additional request parameters"}, {"thinking.private-secret", `parameter "thinking"`},
	} {
		recorder := httptest.NewRecorder()
		recorder.WriteHeader(422)
		json.NewEncoder(recorder).Encode(map[string]any{"error": map[string]any{"param": tc.param, "message": "private-secret"}})
		fault := providerHTTPError(recorder.Result(), map[string]json.RawMessage{"thinking": json.RawMessage(`{}`)})
		if !strings.Contains(fault.Message, tc.want) || !strings.Contains(fault.Message, "422") || strings.Contains(fault.Message, "private-secret") || fault.Retryable {
			t.Fatalf("unsafe or incorrect diagnostic: %+v", fault)
		}
	}
}
