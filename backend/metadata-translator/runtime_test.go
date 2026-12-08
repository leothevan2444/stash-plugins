package translator

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRuntimeTracksIndividualParallelCompletions(t *testing.T) {
	entered := make(chan struct{}, 2)
	gates := []chan struct{}{make(chan struct{}), make(chan struct{})}
	var once [2]sync.Once
	release := func(i int) { once[i].Do(func() { close(gates[i]) }) }
	app, host, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		i := 0
		if strings.Contains(fields["title"], "Second") {
			i = 1
		}
		entered <- struct{}{}
		<-gates[i]
		return translated(fields, n)
	})
	host.change(Scene{ID: "2", Code: "TEST-002", Title: "Second scene"})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := app.Submit(ctx, Submit{IDs: []string{"1", "2"}, Locale: "en"}); err != nil {
		t.Fatal(err)
	}
	var token string
	if err := app.DB.QueryRow(`SELECT token FROM worker`).Scan(&token); err != nil {
		t.Fatal(err)
	}
	type result struct {
		scenes []map[string]any
		err    error
	}
	updates := make(chan result, 30)
	app.Progress = func(float64) {
		v, err := app.RuntimeStatus(ctx, []string{token})
		if err != nil {
			updates <- result{err: err}
			return
		}
		updates <- result{scenes: v.([]map[string]any)[0]["scenes"].([]map[string]any)}
	}
	done := make(chan error, 1)
	go func() { _, err := app.Worker(ctx, token); done <- err }()
	t.Cleanup(func() { release(0); release(1); <-done })
	for range 2 {
		select {
		case <-entered:
		case <-ctx.Done():
			t.Fatal("cross-scene concurrency was lost")
		}
	}
	v, err := app.RuntimeStatus(ctx, []string{token})
	if err != nil {
		t.Fatal(err)
	}
	entry := v.([]map[string]any)[0]
	scenes := entry["scenes"].([]map[string]any)
	if entry["state"] != "running" || len(scenes) != 2 || scenes[1]["scene_ref"].(map[string]string)["code"] != "TEST-002" {
		t.Fatalf("invalid active snapshot: %#v", entry)
	}
	release(0)
	for {
		select {
		case update := <-updates:
			if update.err != nil {
				t.Fatal(update.err)
			}
			if len(update.scenes) == 1 && update.scenes[0]["entity_id"] == "2" {
				return // The second request is still blocked until cleanup.
			}
		case <-ctx.Done():
			t.Fatal("individual completion did not update native progress")
		}
	}
}

func TestRuntimeStatusReadOnlyAndLeaseScoped(t *testing.T) {
	app, host, _ := setup(t, translated)
	ctx := context.Background()
	token := strings.Repeat("a", 32)
	if _, err := app.DB.Exec(`INSERT INTO worker VALUES(1,?,'1',?,'scheduled')`, token, now()+60000); err != nil {
		t.Fatal(err)
	}
	for _, phase := range []string{"scheduled", "inactive"} {
		v, err := app.Handle(ctx, Request{Version: 1, Operation: "runtime.status", Payload: []byte(`{"tokens":["` + token + `"]}`)})
		if err != nil {
			t.Fatal(err)
		}
		entry := v.([]map[string]any)[0]
		if entry["state"] != phase || len(entry["scenes"].([]map[string]any)) != 0 || host.scheduled != 0 {
			t.Fatalf("read mutated scheduling or exposed expired state: %#v", entry)
		}
		app.DB.Exec(`UPDATE worker SET expires=0`)
	}
	if _, err := app.RuntimeStatus(ctx, []string{"invalid"}); err == nil {
		t.Fatal("invalid token accepted")
	}
	if _, err := app.RuntimeStatus(ctx, make([]string, 33)); err == nil {
		t.Fatal("unbounded request accepted")
	}
}

func TestRuntimeExcludesCancelledAndOtherOwners(t *testing.T) {
	app, _, _ := setup(t, translated)
	ctx := context.Background()
	job := submit(t, app, false)
	var token string
	app.DB.QueryRow(`SELECT token FROM worker`).Scan(&token)
	if _, err := app.claim(ctx, token); err != nil {
		t.Fatal(err)
	}
	app.DB.Exec(`UPDATE worker SET phase='running'`)
	read := func(token string) int {
		t.Helper()
		v, err := app.RuntimeStatus(ctx, []string{token})
		if err != nil {
			t.Fatal(err)
		}
		return len(v.([]map[string]any)[0]["scenes"].([]map[string]any))
	}
	if read(token) != 1 || read(strings.Repeat("f", 32)) != 0 {
		t.Fatal("scene ownership is not scoped to its native dispatch")
	}
	if _, err := app.Cancel(ctx, job); err != nil {
		t.Fatal(err)
	}
	if read(token) != 0 {
		t.Fatal("cancelled work remained visible")
	}
}
