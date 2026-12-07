package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestModelListDiscovery(t *testing.T) {
	for _, key := range []string{"", "synthetic-key"} {
		t.Run(key, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				auth := ""
				if key != "" {
					auth = "Bearer " + key
				}
				if r.Method != "GET" || r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != auth || r.ContentLength > 0 {
					t.Errorf("unexpected discovery request")
				}
				fmt.Fprint(w, `{"data":[{"id":"z-model"},{"id":"a-model"},{"id":"z-model"},{"id":""},{"id":42}]}`)
			}))
			defer server.Close()
			c := DefaultConfig()
			c.BaseURL = server.URL + "/v1"
			c.Model = ""
			models, err := listModels(context.Background(), c, key)
			if err != nil || !reflect.DeepEqual(models, []string{"a-model", "z-model"}) {
				t.Fatalf("models=%v err=%v", models, err)
			}
		})
	}
}

func TestModelListFailuresAndEmpty(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		valid      bool
	}{
		{"empty", `{"data":[]}`, 200, true},
		{"missing", `{}`, 200, false},
		{"null", `{"data":null}`, 200, false},
		{"malformed", `synthetic-secret`, 200, false},
		{"unauthorized", `synthetic-secret`, 401, false},
		{"unsupported", `synthetic-secret`, 404, false},
		{"oversized", strings.Repeat("x", (2<<20)+1), 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tc.status); fmt.Fprint(w, tc.body) }))
			defer server.Close()
			c := DefaultConfig()
			c.BaseURL = server.URL
			models, err := listModels(context.Background(), c, "synthetic-secret")
			if tc.valid {
				if err != nil || models == nil || len(models) != 0 {
					t.Fatalf("models=%v err=%v", models, err)
				}
				return
			}
			if err == nil || strings.Contains(err.Error(), "synthetic-secret") {
				t.Fatalf("unsafe or absent error: %v", err)
			}
		})
	}
	if _, err := listModels(context.Background(), DefaultConfig(), ""); err == nil {
		t.Fatal("missing URL accepted")
	}
}

func TestModelListDeniesRedirectAndCancellation(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("redirect forwarded request") }))
	defer target.Close()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer source.Close()
	c := DefaultConfig()
	c.BaseURL = source.URL
	if _, err := listModels(context.Background(), c, "synthetic-key"); err == nil {
		t.Fatal("redirect accepted")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := listModels(ctx, c, ""); err == nil {
		t.Fatal("cancellation ignored")
	}
}

func TestModelListOperationUsesSavedConnectionWithoutChangingModel(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer saved-synthetic-key" {
			t.Error("saved connection was not used")
		}
		fmt.Fprint(w, `{"data":[{"id":"discovered-model"}]}`)
	}))
	defer server.Close()
	app, err := Open(t.TempDir(), newHost())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	c := DefaultConfig()
	c.BaseURL = server.URL + "/v1"
	raw, _ := json.Marshal(map[string]any{"config": c, "api_key": "saved-synthetic-key"})
	if _, err = app.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	result, err := app.Handle(context.Background(), Request{Version: 1, Operation: "models.list"})
	if err != nil {
		t.Fatal(err)
	}
	models := result.(map[string]any)["models"]
	if !reflect.DeepEqual(models, []string{"discovered-model"}) {
		t.Fatalf("unexpected models: %v", models)
	}
	after, err := app.Config()
	if err != nil || after.Model != "" || after.BaseURL != c.BaseURL {
		t.Fatalf("discovery modified configuration: %v", err)
	}
}
