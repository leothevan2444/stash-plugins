package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBatchRouting(t *testing.T) {
	for _, tc := range []struct{ mode, tracks, action, reason string }{
		{"complete", "", "both", ""}, {"complete", "ja", "translate", ""}, {"complete", "zh", "generate", ""},
		{"complete", "ja zh", "", "covered"}, {"complete", "ja ja", "", "multiple_sources"},
		{"complete", "00", "", "unknown_language"}, {"both", "ja", "", "covered"},
		{"generate", "zh", "generate", ""}, {"translate", "", "", "no_source"},
		{"translate", "ja zh", "", "covered"}, {"translate", "jpn", "translate", ""},
	} {
		plan := Plan{Mode: tc.mode, Options: Options{Language: "japanese", Target: "chinese", Format: "srt"}}
		plan.validate()
		if action, reason := plan.decide(strings.Fields(tc.tracks)); action != tc.action || reason != tc.reason {
			t.Errorf("%+v: %s %s", tc, action, reason)
		}
	}
	expectFailure(t, "batch_languages", func() {
		Plan{Mode: "complete", Options: Options{Language: "english", Target: "english", Format: "srt"}}.validate()
	})
}

func TestBatchScopeAndLifecycle(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/status":
			fmt.Fprint(w, `{"ready":true}`)
		case "/api/v1/capabilities":
			fmt.Fprint(w, `{"pipelines":{"test":{}},"max_upload_mb":100}`)
		case "/graphql":
			var req struct {
				Query     string
				Variables struct {
					Filter struct {
						Page int
						Q    string
					}
					SceneFilter struct{ Code string } `json:"scene_filter"`
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if strings.Contains(req.Query, "runPluginTask") {
				fmt.Fprint(w, `{"data":{"runPluginTask":"1"}}`)
				return
			}
			if strings.Contains(req.Query, "scenes{id code}") {
				fmt.Fprint(w, `{"data":{"findScenes":{"scenes":[]}}}`)
				return
			}
			if req.Variables.Filter.Q != "query" || req.Variables.SceneFilter.Code != "test" {
				t.Error("scope was lost")
			}
			var scenes []Scene
			start := (req.Variables.Filter.Page - 1) * 100
			for i := start; i < min(start+100, 205); i++ {
				id := fmt.Sprint(i + 1)
				scenes = append(scenes, Scene{ID: id, Files: []File{{ID: id}}})
			}
			json.NewEncoder(w).Encode(M{"data": M{"findScenes": M{"scenes": scenes}}})
		default:
			t.Error(r.URL.Path)
		}
	}))
	defer server.Close()
	a.base = server.URL
	a.cfg.URL = server.URL
	scope := Scope{Filter: M{"q": "query", "page": 4}, SceneFilter: M{"code": "test"}}
	draft := a.draft(scope)
	if draft["Total"] != 205 {
		t.Fatal(draft)
	}
	p := Payload{Mode: "generate", Options: Options{Language: "japanese", Format: "srt"}, ID: draft["ID"].(string)}
	if a.plan(p, false)["Count"] != 205 || a.nextJob() != "" {
		t.Fatal("preview scheduled work")
	}
	a.plan(p, true)
	expectFailure(t, "draft", func() { a.plan(p, true) })
	if a.overview(1)["Total"] != 1 || len(a.batchDetails(p)["Items"].([]Job)) != 20 {
		t.Fatal("incorrect grouping")
	}
	p2 := p
	p2.ID = a.draft(scope)["ID"].(string)
	if a.plan(p2, false)["Count"] != 0 {
		t.Fatal("duplicate work")
	}
	var active []Job
	for i := 0; i < 3; i++ {
		j := a.get(a.nextJob())
		if _, ok := a.admit(j); !ok {
			t.Fatal("admission failed")
		}
		a.save(j, now()+100)
		active = append(active, j)
	}
	if a.nextJob() == "" {
		t.Fatal("active jobs blocked the next group")
	}
	retrying := active[0]
	retrying.Status, retrying.Failures, retrying.Problem = "uploading", 1, "http_429"
	a.save(retrying, now()+100)
	if a.nextJob() != "" {
		t.Fatal("admitted new work during upload backoff")
	}
	a.save(active[0], now()+100)
	a.batchAction("batch.pause", p)
	active[0].Active = false
	active[0].Problem = "audio"
	a.save(active[0], 0)
	if a.nextJob() != "" || a.summary(p.ID).Status != "paused" {
		t.Fatal("pause failed")
	}
	a.batchAction("batch.resume", p)
	if a.nextJob() == "" {
		t.Fatal("resume failed")
	}
	expectFailure(t, "confirm", func() { a.batchAction("batch.cancel", p) })
	p.Confirm = true
	a.batchAction("batch.cancel", p)
	for _, j := range active[1:] {
		if !a.get(j.ID).Cancel {
			t.Fatal("active task not canceled")
		}
		a.worker()
	}
	if b := a.summary(p.ID); b.Counts["canceled"] != 204 || b.Counts["failed"] != 1 || b.Active {
		t.Fatal(b)
	}
	a.batchAction("batch.retry", p)
	if a.nextJob() != active[0].ID || a.summary(p.ID).Counts["waiting"] != 1 {
		t.Fatal("retried wrong children")
	}
}

func TestBatchFairness(t *testing.T) {
	a := testApp(t)
	for _, id := range []string{"a", "b"} {
		a.exec("INSERT INTO batches(id,plan) VALUES(?,'{}')", id)
		for i := 0; i < 2; i++ {
			j := Job{ID: fmt.Sprint(id, i), Batch: id, Active: true, Status: "waiting"}
			a.exec("INSERT INTO jobs(id,batch,phase,due,body) VALUES(?,?,'waiting',0,?)", j.ID, id, encode(j))
		}
	}
	j := a.get(a.nextJob())
	a.admit(j)
	a.save(j, now()+60)
	if a.get(a.nextJob()).Batch == j.Batch {
		t.Fatal("batch starvation")
	}
	a.exec("INSERT INTO jobs(id,due,body) VALUES('interactive',0,'{}')")
	if a.nextJob() != "interactive" {
		t.Fatal("interactive job should run first")
	}
}

func TestIngestionOptIn(t *testing.T) {
	a := testApp(t)
	save := func(enabled bool) {
		a.handle(Request{"settings.save", Payload{Settings: Settings{URL: "http://example.invalid", GenerateOnCreate: enabled}}})
		a.loadSettings()
	}
	save(false)
	a.recordScene("1")
	if a.hasWork() {
		t.Fatal("disabled hook queued work")
	}
	save(true)
	for range 2 {
		a.recordScene("2")
	}
	if !a.hasWork() || a.value("ingest:2") != "2" {
		t.Fatal("missing import")
	}
	a.set("timer_enabled", "0")
	a.importScenes()
	if a.value("ingest:2") != "2" {
		t.Fatal("manual stop ignored")
	}
	save(false)
	if a.hasWork() {
		t.Fatal("pending import retained")
	}
	p := Plan{Mode: "generate"}
	if _, reason := p.decide([]string{"en"}); reason != "covered" {
		t.Fatal("unknown source could replace an existing subtitle")
	}
}
