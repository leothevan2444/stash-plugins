package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

func TestWorkerBatchBudgetUsesConcurrencySnapshotAndRequeuesRemainder(t *testing.T) {
	for _, concurrency := range []int{1, 3, 8} {
		t.Run(fmt.Sprint(concurrency), func(t *testing.T) {
			app, host, requests := setup(t, translated)
			ctx := context.Background()
			cfg, err := app.Config()
			if err != nil {
				t.Fatal(err)
			}
			cfg.Concurrency = concurrency
			save := func() error {
				raw, err := json.Marshal(map[string]any{"config": cfg})
				if err != nil {
					return err
				}
				_, err = app.SaveSettings(raw)
				return err
			}
			if err := save(); err != nil {
				t.Fatal(err)
			}
			limit := concurrency * 5
			ids := []string{}
			for i := 1; i <= limit+1; i++ {
				id := fmt.Sprint(i)
				host.change(Scene{ID: id, Title: "Japanese sample " + id})
				ids = append(ids, id)
			}
			if _, err := app.Submit(ctx, Submit{IDs: ids, Fields: []string{"title"}, Locale: "en"}); err != nil {
				t.Fatal(err)
			}
			var token string
			if err := app.DB.QueryRow(`SELECT token FROM worker`).Scan(&token); err != nil {
				t.Fatal(err)
			}
			// Changing settings after the worker captures them affects the next batch.
			var changed sync.Once
			var saveErr error
			app.Progress = func(float64) {
				changed.Do(func() {
					cfg.Concurrency = 1
					if concurrency == 1 {
						cfg.Concurrency = 8
					}
					saveErr = save()
				})
			}
			result, err := app.Worker(ctx, token)
			if err != nil || saveErr != nil {
				t.Fatalf("worker: %v; settings: %v", err, saveErr)
			}
			if result.(map[string]any)["processed_scenes"] != limit || requests.Load() != int32(limit) {
				t.Fatalf("expected %d scene attempts, got %v (%d requests)", limit, result, requests.Load())
			}
			if scalar(t, app, `SELECT count(*) FROM items WHERE state='queued'`) != 1 || scalar(t, app, `SELECT count(*) FROM items WHERE state='succeeded'`) != limit {
				t.Fatal("batch crossed its limit or lost pending work")
			}
			var next string
			if err := app.DB.QueryRow(`SELECT token FROM worker WHERE phase='scheduled'`).Scan(&next); err != nil || next == token {
				t.Fatalf("remaining work was not scheduled as a new batch: %v", err)
			}
			drain(t, app)
			if requests.Load() != int32(limit+1) || scalar(t, app, `SELECT count(*) FROM items WHERE state!='succeeded'`) != 0 {
				t.Fatal("next batch failed to finish the remainder")
			}
		})
	}
}
