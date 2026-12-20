package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestExtractionLimit(t *testing.T) {
	a := testApp(t)
	a.set("config", `{"Settings":{"URL":"http://example.test"}}`)
	a.loadSettings()
	if a.cfg.ExtractionConcurrency != 1 {
		t.Fatal(a.cfg.ExtractionConcurrency)
	}
	save := func(n int) {
		a.handle(Request{Operation: "settings.save", Payload: Payload{Settings: Settings{URL: a.cfg.URL, ExtractionConcurrency: n}}})
		a.loadSettings()
	}
	for n := 1; n <= 5; n++ {
		save(n)
		if a.cfg.ExtractionConcurrency != n {
			t.Fatal(a.cfg)
		}
	}
	save(0)
	if a.cfg.ExtractionConcurrency != 5 {
		t.Fatal("an older client reset concurrency")
	}
	for _, n := range []int{-1, 6} {
		expectFailure(t, "input", func() { save(n) })
	}
	a.exec("INSERT INTO batches(id,created,plan) VALUES('b',1,'{\"Mode\":\"both\"}')")
	for i := range 6 {
		id := fmt.Sprint(i)
		j := Job{ID: id, Batch: "b", Mode: "both", Active: true, Status: "waiting"}
		a.exec("INSERT INTO jobs(id,batch,phase,due,body) VALUES(?,'b','waiting',0,?)", id, encode(j))
	}
	work := a.claimWork()
	if len(work) != 5 || a.summary("b").Counts["waiting"] != 1 {
		t.Fatal("five slots were not admitted")
	}
	for i, item := range work {
		if item.job.ID != fmt.Sprint(i) {
			t.Fatal("duplicate or out-of-order admission")
		}
		j := item.job
		j.Status, j.RemoteID = "running", "remote-"+j.ID
		a.save(j, now()+90)
	}
	a.cfg.ExtractionConcurrency = 1
	if next := a.claimWork(); len(next) != 1 || next[0].job.ID != "5" {
		t.Fatal("remote jobs blocked the next extraction")
	}
}

func TestParallelExtraction(t *testing.T) {
	a := testApp(t)
	a.cfg.ExtractionConcurrency = 5
	// All five processes must reach the barrier before any can produce output.
	ffmpeg := filepath.Join(a.dir, "ffmpeg")
	script := `#!/bin/sh
set -eu
for path do :; done
touch "$path.started"
count=0
while [ ! -f "$PWD/released" ]; do
 count=$((count+1))
 [ "$count" -lt 500 ] || exit 2
 sleep 0.01
done
case "$path" in */2.part) exit 3;; esac
echo fLaC > "$path"
`
	t.Chdir(a.dir)
	if err := os.WriteFile(ffmpeg, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	var busy atomic.Bool
	var uploads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/graphql":
			var req struct{ Variables struct{ ID string } }
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
				return
			}
			id := req.Variables.ID
			json.NewEncoder(w).Encode(M{"data": M{
				"configuration": M{"general": M{"ffmpegPath": ffmpeg}},
				"findScene":     Scene{ID: id, Files: []File{{ID: id, Path: filepath.Join(a.dir, id+".mp4")}}},
			}})
		case "/api/v1/transcribe":
			if busy.Swap(true) {
				t.Error("concurrent uploads")
			}
			defer busy.Store(false)
			id := r.Header.Get("Idempotency-Key")
			if id == "1" || id == "2" {
				t.Error("uploaded canceled or failed input")
			}
			uploads.Add(1)
			time.Sleep(15 * time.Millisecond)
			json.NewEncoder(w).Encode(M{"id": id})
		default:
			json.NewEncoder(w).Encode(M{"id": filepath.Base(r.URL.Path), "status": "running"})
		}
	}))
	defer server.Close()
	a.base = server.URL
	a.cfg.URL = server.URL
	for i := range 6 {
		id := fmt.Sprint(i)
		if err := os.WriteFile(id+".mp4", nil, 0600); err != nil {
			t.Fatal(err)
		}
		j := Job{ID: id, Scene: id, File: id, Server: a.cfg.URL, Stamp: a.media(id, id, false).Stamp, Mode: "generate", Status: "pending", Active: true, Limit: 1024 * 1024}
		a.exec("INSERT INTO jobs(id,file,due,body) VALUES(?,?,0,?)", id, id, encode(j))
	}
	done := make(chan any, 1)
	go func() {
		defer func() { done <- recover() }()
		a.worker()
	}()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		matches, _ := filepath.Glob("temp/*.started")
		if len(matches) == 5 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	matches, _ := filepath.Glob("temp/*.started")
	if len(matches) != 5 {
		t.Errorf("expected five concurrent processes, got %d", len(matches))
	}
	a.action("cancel", Payload{ID: "1"})
	if err := os.WriteFile("released", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if uploads.Load() != 3 || a.get("1").Status != "canceled" || a.get("2").Problem != "audio" || a.get("5").Status != "pending" {
		t.Fatal("unexpected sibling results", uploads.Load())
	}
	for _, id := range []string{"0", "3", "4"} {
		if j := a.get(id); j.RemoteID != id || j.Status != "running" {
			t.Fatal(id, j.Status, j.Problem)
		}
	}
}

func TestIndependentReconciliation(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"id":%q,"status":"running","progress":{"percent":71}}`, filepath.Base(r.URL.Path))
	}))
	defer server.Close()
	a.cfg.URL = server.URL
	for _, id := range []string{"busy", "free"} {
		j := Job{ID: id, RemoteID: id, File: id, Server: server.URL, Status: "queued", Active: true}
		a.exec("INSERT INTO jobs(id,file,due,body) VALUES(?,?,0,?)", id, id, encode(j))
	}
	defer a.lock("worker")()
	a.set("dispatch", fmt.Sprint(now()+90))
	defer a.lock(lockKey("job", "busy"))()
	if !a.reconcile() || a.get("busy").Percent != nil || a.get("free").Percent == nil {
		t.Fatal("upload or unrelated job blocked remote progress")
	}
	j := a.get("free")
	defer a.lock(lockKey("file", j.File))()
	if a.syncOne(&j, &Artifact{}, false) {
		t.Fatal("write raced an edit")
	}
}

func TestRemoteQueueDoesNotLimitExtraction(t *testing.T) {
	a := testApp(t)
	a.cfg.ExtractionConcurrency = 3
	a.exec("INSERT INTO batches(id,created,plan) VALUES('bulk',1,'{\"Mode\":\"generate\"}')")
	const total = 32
	for i := range total {
		j := Job{ID: fmt.Sprint(i), Batch: "bulk", Active: true, Mode: "generate", Status: "waiting"}
		a.exec("INSERT INTO jobs(id,batch,phase,due,body) VALUES(?,'bulk','waiting',0,?)", j.ID, encode(j))
	}
	for submitted := 0; submitted < total; {
		work := a.claimWork()
		if len(work) != min(3, total-submitted) {
			t.Fatalf("after %d submissions claimed %d", submitted, len(work))
		}
		for _, item := range work {
			j := item.job
			j.Status, j.RemoteID = "queued", "remote-"+j.ID
			a.save(j, 0)
			submitted++
		}
	}
	if a.nextJob() != "" || a.summary("bulk").Counts["active"] != total {
		t.Fatal("submitted jobs were rescheduled or lost")
	}
}
