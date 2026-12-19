package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testApp(t *testing.T) *App {
	t.Helper()
	a := &App{dir: t.TempDir()}
	a.open()
	t.Cleanup(func() { a.db.Close() })
	return a
}

func expectFailure(t *testing.T, code string, action func()) {
	t.Helper()
	defer func() {
		if got := safe(recover()); got != code {
			t.Fatalf("expected %s, got %s", code, got)
		}
	}()
	action()
	t.Fatal("operation unexpectedly succeeded")
}

func TestSettingsAndRequests(t *testing.T) {
	a := testApp(t)
	a.handle(Request{"settings.save", Payload{Settings: Settings{URL: "https://example.test/"}, Key: "test-secret"}})
	if strings.Contains(encode(a.handle(Request{Operation: "settings.get"})), "test-secret") {
		t.Fatal("secret returned")
	}
	expectFailure(t, "address", func() { address("http://user:pass@example.test") })
	j := Job{ID: "job", Mode: "both", Options: Options{Format: "srt", Language: "japanese", Target: "chinese"}}
	if j.params()["translation"].(M)["enabled"] != true {
		t.Fatal("translation disabled")
	}
	j.Mode = "translate"
	if j.params()["engine"] != nil || j.params()["translation"].(M)["enabled"] != nil {
		t.Fatal("transcription options in translation")
	}
	j.Mode = "generate"
	if j.params()["translation"] != nil {
		t.Fatal("unrequested translation")
	}
}

func TestPublication(t *testing.T) {
	a := testApp(t)
	path := filepath.Join(a.dir, "film.ja.srt")
	old := []byte("1\n00:00:01,000 --> 00:00:02,000\nOld\n")
	validate(old, "srt")
	expectFailure(t, "subtitle", func() { validate(old, "vtt") })
	x := Artifact{Format: "srt", Existing: digest(old)}
	publish(a, path, old, &x, false)
	expectFailure(t, "readonly", func() { publish(a, path, []byte("new"), &x, false) })
	if digest(read(path)) != x.Existing {
		t.Fatal("overwrote existing file")
	}
	publish(a, path, []byte("new"), &x, true)
	if digest(read(filepath.Join(a.dir, "backups", x.Existing+".srt"))) != x.Existing {
		t.Fatal("missing backup")
	}
	expectFailure(t, "changed", func() { publish(a, path, old, &x, true) })
}

func TestRemoteActionsAndPartialResults(t *testing.T) {
	for _, tc := range []struct {
		state, remote, post string
		cancel              bool
	}{
		{"running", "running", "cancel", true}, {"retrying", "failed", "retry", false}, {"retrying", "failed", "", true}, {"running", "succeeded", "", false},
	} {
		t.Run(tc.state+tc.post+tc.remote, func(t *testing.T) {
			a := testApp(t)
			requests := make(chan string, 4)
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests <- r.Method + " " + r.URL.Path
				fmt.Fprintf(w, `{"id":"r","status":"%s","artifacts":[{"role":"translation","id":"a","partial":true,"language":"zh","format":"srt","Hash":"untrusted"}]}`, tc.remote)
			}))
			defer s.Close()
			a.cfg.URL = s.URL
			j := Job{ID: "test", RemoteID: "r", Status: tc.state, Server: s.URL, Active: true, Options: Options{Format: "srt"}}
			a.exec("INSERT INTO jobs(id,body,due,cancel) VALUES(?,?,0,?)", j.ID, encode(j), tc.cancel)
			a.worker()
			if <-requests != "GET /api/v1/tasks/r" {
				t.Fatal("failed to reconcile first")
			}
			if tc.post != "" && (len(requests) != 1 || <-requests != "POST /api/v1/tasks/r/"+tc.post) {
				t.Fatal("unexpected action")
			}
			if len(requests) != 0 {
				t.Fatal("unexpected request")
			}
			j = a.get(j.ID)
			if tc.remote == "succeeded" && (j.Artifacts[0].State != "partial" || j.Artifacts[0].Hash != "") {
				t.Fatal("invalid artifact state")
			}
		})
	}
}

func TestOfflineSyncAndCleanup(t *testing.T) {
	a := testApp(t)
	j := Job{ID: "job", RemoteID: "expired", Status: "succeeded", Active: true, Artifacts: []Artifact{{ID: "art", State: "synced"}}}
	a.exec("INSERT INTO jobs(id,body,due) VALUES(?,?,0)", j.ID, encode(j))
	check(os.WriteFile(a.cache(j.ID, "art"), []byte("data"), 0600), "storage")
	a.worker()
	if got := a.get(j.ID); got.Active || got.Problem != "" {
		t.Fatal("unexpected remote lookup")
	}
	a.action("clear", Payload{Confirm: true})
	if _, err := os.Stat(a.cache(j.ID, "art")); !os.IsNotExist(err) {
		t.Fatal("cache not cleared")
	}
}

func TestBackgroundSyncStatus(t *testing.T) {
	a := testApp(t)
	status := func() M { return a.handle(Request{Operation: "sync.status"}).(M) }
	a.handle(Request{Operation: "sync"})
	if status()["Heartbeat"] != int64(0) {
		t.Fatal("browser request recorded as scheduled check")
	}
	a.handle(Request{Operation: "sync", Payload: Payload{Heartbeat: true}})
	if status()["Recent"] != true {
		t.Fatal("missed scheduled check")
	}
	a.set("heartbeat", fmt.Sprint(now()-91))
	if status()["Recent"] != false {
		t.Fatal("stale heartbeat still shown as current")
	}
}

func TestImportSourcesOnce(t *testing.T) {
	a := testApp(t)
	a.exec("DELETE FROM kv WHERE k='sources_initialized'")
	x := Artifact{Language: "ja", Format: "srt", Role: "original", Hash: digest([]byte("test")), State: "synced"}
	a.exec("INSERT INTO jobs(id,file,body) VALUES('one','f',?)", encode(Job{Artifacts: []Artifact{x}}))
	a.importSources()
	m := Media{File: File{ID: "f"}, Subs: []Caption{{Language: "ja", Format: "srt", Hash: x.Hash}}}
	a.identifySources(&m)
	if m.Subs[0].Origin != "original" {
		t.Fatal("old result missing")
	}
	a.exec("DELETE FROM subtitle_sources")
	a.importSources()
	m.Subs[0].Origin = ""
	a.identifySources(&m)
	if m.Subs[0].Origin != "" {
		t.Fatal("deleted record was recreated")
	}
}
