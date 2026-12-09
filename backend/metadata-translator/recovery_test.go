package translator

import (
	"context"
	"encoding/json"
	"testing"
)

func TestInterruptedWorkerRecoveryIsPersistedBoundedAndManualResettable(t *testing.T) {
	a, h, calls := setup(t, translated)
	ctx := context.Background()
	submit(t, a, false)
	for attempt := 0; attempt < 4; attempt++ {
		var native string
		a.DB.QueryRow(`SELECT job_id FROM worker`).Scan(&native)
		h.mu.Lock()
		h.jobs[native] = "FINISHED"
		before := h.scheduled
		h.mu.Unlock()
		warning := a.Kick(ctx)
		h.mu.Lock()
		scheduled := h.scheduled
		h.mu.Unlock()
		if attempt < 3 {
			if warning != "" || scheduled != before+1 {
				t.Fatalf("recovery %d failed: %s", attempt, warning)
			}
		} else if warning != recoveryPausedMessage || scheduled != before {
			t.Fatal("repeated interruptions did not pause")
		}
	}
	for range 3 {
		result, err := a.Handle(ctx, Request{Version: 1, Operation: "resume", Payload: json.RawMessage(`{"automatic":true}`)})
		if err != nil || !result.(map[string]any)["recovery_paused"].(bool) {
			t.Fatal("automatic recovery bypassed persistent pause", result, err)
		}
	}
	if scalar(t, a, `SELECT CAST(value AS INTEGER) FROM meta WHERE key='worker_interruptions'`) != 4 {
		t.Fatal("same dispatch counted more than once")
	}
	if calls.Load() != 0 {
		t.Fatal("recovery itself performed a translation")
	}
	// The raw native task has no payload and is the explicit manual fallback.
	if result, err := a.Handle(ctx, Request{Version: 1, Operation: "resume"}); err != nil || result.(map[string]any)["dispatch_error"] != "" {
		t.Fatal(result, err)
	}
	drain(t, a)
	if calls.Load() != 1 || scalar(t, a, `SELECT count(*) FROM meta WHERE key LIKE 'worker_interrupt%'`) != 0 {
		t.Fatal("successful recovery did not reset interruption streak")
	}
}
