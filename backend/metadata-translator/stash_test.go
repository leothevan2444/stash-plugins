package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func stashTestServer(t *testing.T, handler http.HandlerFunc) *Stash {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	parsed, _ := url.Parse(server.URL)
	host, port, _ := net.SplitHostPort(parsed.Host)
	number, _ := strconv.Atoi(port)
	return &Stash{Connection: Connection{Scheme: "http", Host: host, Port: number}}
}

func TestStashSceneRequestsDeduplicateIDs(t *testing.T) {
	host := stashTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Variables struct {
				IDs []string `json:"ids"`
			} `json:"variables"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		if strings.Join(body.Variables.IDs, ",") != "1,2" {
			t.Errorf("duplicate or reordered IDs: %v", body.Variables.IDs)
		}
		fmt.Fprint(w, `{"data":{"findScenes":{"scenes":[{"id":"1"},{"id":"2"}]}}}`)
	})
	for _, scope := range []bool{false, true} {
		var err error
		if scope {
			_, err = host.SceneScope(context.Background(), []string{"1", "1", "2", "2"}, nil)
		} else {
			_, err = host.Scenes(context.Background(), []string{"1", "1", "2", "2"}, nil)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestStashFailureDiagnosticsAreSanitized(t *testing.T) {
	for _, tc := range []struct {
		name, body, want string
		status           int
	}{
		{"duplicate", `{"errors":[{"message":"validating ids: duplicate id found: private-secret"}]}`, "duplicate scene IDs", 200},
		{"schema", `{"errors":[{"message":"Cannot query field private-secret"}]}`, "query schema", 200},
		{"missing", `{"errors":[{"message":"private-secret not found"}]}`, "may have been deleted", 200},
		{"other", `{"errors":[{"message":"private-secret"}]}`, "server logs", 200},
		{"authentication", `private-secret`, "not authorized", 401},
		{"server", `private-secret`, "HTTP 500", 500},
		{"invalid", `private-secret`, "invalid GraphQL response", 200},
		{"empty", `{"data":null}`, "no GraphQL data", 200},
		{"invalid data", `{"data":{"findScenes":{"scenes":"private-secret"}}}`, "unexpected GraphQL data", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			host := stashTestServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tc.status); fmt.Fprint(w, tc.body) })
			_, err := host.Scenes(context.Background(), []string{"1"}, nil)
			if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private-secret") {
				t.Fatalf("unsafe or absent diagnostic: %v", err)
			}
		})
	}
}

type uniqueSceneHost struct {
	*fakeHost
	t *testing.T
}

func (h *uniqueSceneHost) Scenes(ctx context.Context, ids []string, filter json.RawMessage) ([]Scene, error) {
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			h.t.Errorf("duplicate ID submitted to Stash: %s", id)
		}
		seen[id] = true
	}
	return h.fakeHost.Scenes(ctx, ids, filter)
}
func TestRetryOfTwoFailedFieldsUsesOneSceneID(t *testing.T) {
	app, host, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 1 {
			return nil, 400
		}
		return translated(fields, n)
	})
	job := submit(t, app, false)
	drain(t, app)
	if scalar(t, app, `SELECT count(*) FROM items WHERE state='failed'`) != 2 {
		t.Fatal("expected both fields to fail")
	}
	app.Host = &uniqueSceneHost{host, t}
	if _, err := app.Retry(context.Background(), job); err != nil {
		t.Fatal(err)
	}
	app.Host = host
	drain(t, app)
	if calls.Load() != 2 || scalar(t, app, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("failed fields were not retried")
	}
}
