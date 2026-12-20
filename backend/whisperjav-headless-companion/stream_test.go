package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func streamJob(a *App, server string) Job {
	j := Job{ID: "local", RemoteID: "remote", Server: server, Status: "running", Stage: "transcribing", Active: true, Attempt: 2}
	a.exec("INSERT INTO jobs(id,file,body,due) VALUES(?,?,?,?)", j.ID, "file", encode(j), now()+60)
	return j
}

func TestStreamReplayAndProgress(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" || r.Header.Get("Last-Event-ID") != "91" || r.URL.Query().Has("tag") || !strings.Contains(r.URL.RawQuery, "task.progress") {
			t.Error("bad subscription")
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		fmt.Fprint(w, "retry: 3000\r\n: ping\r\n")
		fmt.Fprint(w, `id: 4
event: stream.reset
data: {"event":"stream.reset","reason":"invalid_cursor"}

id: 4
event: stream.ready
data: {"event":"stream.ready"}

event: task.progress
data: {"event":"task.progress","task_id":"remote","client_id":"local","stage":"transcribing","attempt":1,"progress":{"percent":99}}

event: task.progress
data: {"event":"task.progress","task_id":"remote","client_id":"local","stage":"transcribing","attempt":2,"progress":{"percent":34.5}}

id: 5
event: task.succeeded
data: {"event":"task.succeeded","client_id":"local","task_id":"remote","attempt":2}

`)
	}))
	defer server.Close()
	streamJob(a, server.URL)
	s := subscription{db: a.db, server: server.URL, key: "test", cursor: "91", wake: make(chan struct{}, 1)}
	live := false
	s.consume(context.Background(), func(ok bool) {
		if ok {
			live = true
		}
	})
	got := a.get("local")
	if !live || got.Percent == nil || *got.Percent != 34.5 || got.Status != "running" || a.value(s.cursorKey()) != "5" || len(s.wake) != 1 {
		t.Fatal(got, s.cursor)
	}
	a.save(got, now()+60)
	var due int64
	if err := a.db.QueryRow("SELECT due FROM jobs").Scan(&due); err != nil || due != 0 {
		t.Fatal("lost event during REST read", due)
	}
}

func TestStreamOwnership(t *testing.T) {
	a := testApp(t)
	streamJob(a, "here")
	s := subscription{db: a.db, server: "here"}
	for _, e := range []taskEvent{
		{Event: "task.failed", Task: "remote", Client: "other", Attempt: 2},
		{Event: "task.failed", Task: "other", Client: "local", Attempt: 2},
		{Event: "task.failed", Task: "remote", Client: "local", Attempt: 1},
	} {
		if changed, err := s.mark(t.Context(), e, "3"); changed || err != nil {
			t.Fatal("foreign event", err)
		}
	}
	s.server = "there"
	deletion := taskEvent{Event: "task.deleted", Task: "remote"}
	if changed, err := s.mark(t.Context(), deletion, "4"); changed || err != nil {
		t.Fatal(err)
	}
	s.server = "here"
	if changed, err := s.mark(t.Context(), deletion, "5"); !changed || err != nil {
		t.Fatal(err)
	}
}

func TestStreamDisconnect(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	s := subscription{server: server.URL}
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	s.consume(ctx, func(bool) {})
	if ctx.Err() == nil {
		t.Fatal("stream was not canceled")
	}
}

func TestSingletonStreamLifecycle(t *testing.T) {
	a := testApp(t)
	connections := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		connections <- r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "id: 8\nevent: stream.ready\ndata: {\"event\":\"stream.ready\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	defer a.stopStream()
	a.wake = make(chan struct{}, 1)
	a.cfg.URL = server.URL
	a.updateStream()
	if a.feed != nil {
		t.Fatal("connected without work")
	}
	streamJob(a, server.URL)
	for _, key := range []string{"first", "second"} {
		a.key = key
		a.updateStream()
		a.updateStream()
		select {
		case <-a.wake:
		case <-time.After(3 * time.Second):
			t.Fatal("no snapshot")
		}
		if !a.feed.live.Load() || len(connections) != 1 || <-connections != "Bearer "+key {
			t.Fatal("unexpected credential or subscriber")
		}
	}
	a.exec("UPDATE jobs SET due=NULL")
	a.updateStream()
	a.feed.idle = time.Now().Add(-time.Minute)
	a.updateStream()
	if a.feed != nil {
		t.Fatal("idle subscriber retained")
	}
}

func TestLiveDeadlineAndFallback(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"id":"remote","attempt":2,"stage":"transcribing","status":"running"}`)
	}))
	defer server.Close()
	a.cfg.URL = server.URL
	j := streamJob(a, server.URL)
	a.feed = &subscription{}
	a.feed.live.Store(true)
	a.exec("UPDATE jobs SET due=0")
	deadline := func() int64 {
		var d int64
		check(a.db.QueryRow("SELECT due FROM jobs").Scan(&d), "storage")
		return d - now()
	}
	if !a.reconcile() || deadline() < 58 || a.reconcile() {
		t.Fatal("unexpected live deadline")
	}
	a.feed.live.Store(false)
	a.refreshRemote()
	if !a.reconcile() || deadline() > 5 || deadline() < 3 {
		t.Fatal("did not resume polling")
	}
	j.Artifacts = []Artifact{{State: "scanning"}}
	if canWait(j) {
		t.Fatal("scan should keep short cadence")
	}
	j.Artifacts = nil
	j.Cancel = true
	if canWait(j) {
		t.Fatal("cancel should keep short cadence")
	}
	j.Failures = 1
	a.save(j, now()+120)
	a.refreshRemote()
	if deadline() < 115 {
		t.Fatal("backoff was bypassed")
	}
}

func TestUnsupportedStream(t *testing.T) {
	for _, status := range []int{401, 404, 422, 429, 503} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) }))
		s := subscription{server: server.URL}
		got := s.consume(t.Context(), func(ok bool) {
			if ok {
				t.Error("false ready")
			}
		})
		server.Close()
		if got != status {
			t.Fatal(got)
		}
	}
}

func TestRemotePauseAndRemoval(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/tasks/remote" {
			fmt.Fprint(w, `{"id":"remote","status":"queued","held":true}`)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	a.cfg.URL = server.URL
	j := streamJob(a, server.URL)
	a.save(j, 0)
	if !a.reconcile() || !a.get(j.ID).Held {
		t.Fatal("remote pause missing")
	}
	j.RemoteID = "deleted"
	j.Artifacts = []Artifact{{State: "synced", ID: "kept"}}
	a.save(j, 0)
	a.reconcile()
	got := a.get(j.ID)
	if got.Active || got.Problem != "remote_missing" || got.Artifacts[0].State != "synced" {
		t.Fatal(got)
	}
}
