package main

import (
	"encoding/json"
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
	if status()["Enabled"] != true || status()["Running"] != false {
		t.Fatal("sync should default to enabled before the first trigger")
	}
	a.handle(Request{Operation: "sync.stop"})
	if status()["Enabled"] != false || a.hookEnabled() {
		t.Fatal("manual stop must survive automatic triggers")
	}
	a.handle(Request{Operation: "resume"})
	if status()["Running"] != false {
		t.Fatal("resume overrode manual stop")
	}
	a.set("timer_enabled", "1")
	lock := a.timerLock()
	defer lock.Close()
	cold := &App{dir: a.dir}
	if !cold.tryTimer() || cold.db != nil || !cold.hookEnabled() {
		t.Fatal("hook should leave the active timer alone")
	}
}

func TestTimerRecoveryPolicy(t *testing.T) {
	a := testApp(t)
	responses := make(chan string, 1)
	responses <- "{}"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, <-responses)
	}))
	defer server.Close()
	a.base = server.URL
	if keep, healthy := a.timerTick(); !keep || healthy {
		t.Fatal("a temporary Stash failure should back off without reporting success")
	}
	responses <- encode(M{"data": M{"plugins": []M{{"id": plugin, "enabled": true}}}})
	if keep, healthy := a.timerTick(); !keep || !healthy || a.value("timer_last") == "" {
		t.Fatal("timer did not recover after a temporary Stash failure")
	}
	responses <- encode(M{"data": M{"plugins": []M{{"id": plugin, "enabled": false}}}})
	if keep, healthy := a.timerTick(); keep || healthy {
		t.Fatal("a disabled plugin should release the singleton lock")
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

func TestEditCueBodyOnly(t *testing.T) {
	for _, s := range []string{
		"\ufeff1\r\n00:00:01,100 --> 00:00:03,500\r\nfirst\r\n\r\n2\r\n00:00:03,600 --> 00:00:04,000\r\nsecond\r\n",
		"WEBVTT\n\nNOTE before cue\nunchanged\n\ncue-1\n00:01.100 --> 00:03.500 align:start\nfirst\n\n00:03.600 --> 00:04.000\nsecond\n",
	} {
		lines := parseLines([]byte(s))
		if len(lines) != 2 || lines[0].Start != 1.1 || lines[0].End != 3.5 || lines[1].Text != "second" {
			t.Fatal(lines)
		}
		text := "new\nsecond line"
		replaced := rewrite([]byte(s), lines, []Edit{{0, text}})
		if strings.Contains(s, "\r\n") {
			text = strings.ReplaceAll(text, "\n", "\r\n")
		}
		if string(replaced) != strings.Replace(s, "first", text, 1) {
			t.Fatal("non-cue bytes changed")
		}
		for _, bad := range []string{"", " \n", "text\n\n2", "00:00 --> 00:01", "test\r"} {
			expectFailure(t, "cue_text", func() { rewrite([]byte(s), lines, []Edit{{0, bad}}) })
		}
		expectFailure(t, "cue_text", func() { rewrite([]byte(s), lines, []Edit{{1, "same"}, {1, "again"}}) })
	}
}

func TestSceneHistoryAcrossPages(t *testing.T) {
	a := testApp(t)
	a.exec("INSERT INTO jobs(id,scene,body) VALUES('done','1',?)", encode(Job{ID: "done", Status: "succeeded"}))
	for i := 0; i < 20; i++ {
		a.exec("INSERT INTO jobs(id,scene,body) VALUES(?,'1',?)", i, encode(Job{Status: "failed"}))
	}
	first := a.list(Payload{Scene: "1", Page: 1})
	second := a.list(Payload{Scene: "1", Page: 2})
	if first["Total"] != 21 || len(first["Items"].([]Job)) != 20 || first["Completed"] != true {
		t.Fatal("expected a full first page and a completion badge")
	}
	if rows := second["Items"].([]Job); len(rows) != 1 || rows[0].ID != "done" {
		t.Fatal("expected the oldest record on the second page")
	}
}

func TestUploadMetadata(t *testing.T) {
	for code, want := range map[string]string{
		" DEMO-123 ": "DEMO-123", "": "scene-42", "  ": "scene-42", "..": "scene-42",
		"試験-123": "試験-123", "A/B\\C": "A_B_C", "A\r\nB": "A__B",
	} {
		if got := uploadBase(code, "42"); got != want {
			t.Errorf("uploadBase(%q) = %q, want %q", code, got, want)
		}
	}
	a := testApp(t)
	path := filepath.Join(a.dir, "private-name.vtt")
	check(os.WriteFile(path, []byte("WEBVTT\n"), 0600), "storage")
	for _, legacy := range []bool{false, true} {
		j := Job{ID: "job-42", Mode: "translate", Source: Caption{Format: "vtt"}, Limit: 512, Status: "uploading"}
		want := "input.vtt"
		if !legacy {
			j.UploadBase, j.Tags = "DEMO-123", []string{"Stash"}
			want = "DEMO-123.vtt"
		}
		restored := decode(encode(j))
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			f, info, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
			} else {
				f.Close()
				if info.Filename != want {
					t.Errorf("got %q, expected %q", info.Filename, want)
				}
			}
			var request M
			if err := json.Unmarshal([]byte(r.FormValue("request")), &request); err != nil {
				t.Error(err)
			}
			tags, present := request["tags"]
			if present == legacy || present && encode(tags) != `["Stash"]` {
				t.Errorf("unexpected tags on restored upload: %v", tags)
			}
			if request["client_id"] != j.ID || r.Header.Get("Idempotency-Key") != j.ID {
				t.Error("retry changed task identity")
			}
			fmt.Fprint(w, `{"id":"remote"}`)
		}))
		a.cfg.URL = server.URL
		a.upload(&restored, path)
		server.Close()
	}
}
