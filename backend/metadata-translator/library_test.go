package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"testing"
)

func (h *fakeHost) LibraryMaxID(context.Context) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	maxID := 0
	for id := range h.scenes {
		n, _ := strconv.Atoi(id)
		if n > maxID {
			maxID = n
		}
	}
	return strconv.Itoa(maxID), nil
}
func (h *fakeHost) LibraryPage(_ context.Context, after, upper string, limit int) ([]Scene, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	lo, _ := strconv.Atoi(after)
	hi, _ := strconv.Atoi(upper)
	ids := []int{}
	for id := range h.scenes {
		n, _ := strconv.Atoi(id)
		if n > lo && n <= hi {
			ids = append(ids, n)
		}
	}
	sort.Ints(ids)
	if len(ids) > limit {
		ids = ids[:limit]
	}
	out := []Scene{}
	for _, n := range ids {
		out = append(out, Scene{ID: strconv.Itoa(n)})
	}
	return out, nil
}
func libraryPreview(t *testing.T, a *App) LibraryPlan {
	t.Helper()
	r, e := a.LibraryBegin(context.Background(), Submit{Locale: "en"})
	if e != nil {
		t.Fatal(e)
	}
	p := r.(map[string]any)["plan"].(LibraryPlan)
	for i := 0; i < 100; i++ {
		p, e = a.libraryStatus(p.ID)
		if e != nil {
			t.Fatal(e)
		}
		if p.Phase == "ready" {
			return p
		}
		if _, e = a.libraryStep(context.Background()); e != nil {
			t.Fatal(e)
		}
	}
	t.Fatal("preview did not finish")
	return p
}

func TestLibraryIncrementalPreviewAndConfirmation(t *testing.T) {
	a, h, calls := setup(t, translated)
	ctx := context.Background()
	submit(t, a, false)
	drain(t, a)
	original := h.scenes["1"]
	original.Details = "Changed details"
	h.change(original)
	h.change(Scene{ID: "2"})
	h.change(Scene{ID: "3", Title: "Active title", Details: "Active details"})
	h.change(Scene{ID: "4", Title: "Failed title"})
	if _, e := a.Submit(ctx, Submit{IDs: []string{"3"}, Locale: "en"}); e != nil {
		t.Fatal(e)
	}
	r, e := a.Submit(ctx, Submit{IDs: []string{"4"}, Locale: "en"})
	if e != nil {
		t.Fatal(e)
	}
	failed := r.(map[string]any)["job_id"].(string)
	a.DB.Exec(`UPDATE items SET state='failed',attempts=3 WHERE entity='4'`)
	a.settleJobs()
	// An unchanged-language marker is a valid cache entry, not a missing translation.
	a.DB.Exec(`UPDATE translations SET unchanged=1,text='' WHERE entity='1' AND field='title'`)
	before := calls.Load()
	p := libraryPreview(t, a)
	if p.Total != 4 || p.MissingScenes != 2 || p.Missing != 2 || p.Active != 2 || p.Cached != 1 || p.Empty != 3 {
		t.Fatalf("wrong incremental summary: %+v", p)
	}
	if calls.Load() != before {
		t.Fatal("preview sent a translation")
	}
	if _, e = a.Submit(ctx, Submit{Plan: p.ID}); e == nil {
		t.Fatal("ordinary submission bypassed library confirmation")
	}
	for range 2 {
		if _, e = a.LibraryConfirm(ctx, p.ID); e != nil {
			t.Fatal(e)
		}
	}
	drain(t, a)
	if calls.Load() != before+3 {
		t.Fatalf("cache/active reuse failed: %d calls", calls.Load()-before)
	}
	if scalar(t, a, `SELECT count(*) FROM items WHERE entity='4'`) != 2 {
		t.Fatal("explicit library submission did not renew terminal failure")
	}
	var oldState string
	a.DB.QueryRow(`SELECT state FROM jobs WHERE id=?`, failed).Scan(&oldState)
	if oldState != "failed" {
		t.Fatal("old failure history was rewritten")
	}
	p2 := libraryPreview(t, a)
	if p2.Missing != 0 || p2.Active != 0 || p2.Cached != 5 {
		t.Fatalf("second run is not incremental: %+v", p2)
	}
	if _, e = a.LibraryCancel(ctx, p2.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = a.LibraryConfirm(ctx, p2.ID); e == nil {
		t.Fatal("cancelled preview confirmed")
	}
}

func TestLibraryLargeScopeIsBoundedAndResumable(t *testing.T) {
	a, h, calls := setup(t, translated)
	ctx := context.Background()
	for i := 2; i <= 10001; i++ {
		h.change(Scene{ID: fmt.Sprint(i), Title: "Sample"})
	}
	r, e := a.LibraryBegin(ctx, Submit{Locale: "en", Fields: []string{"title"}})
	if e != nil {
		t.Fatal(e)
	}
	p := r.(map[string]any)["plan"].(LibraryPlan)
	var token string
	a.DB.QueryRow(`SELECT token FROM worker`).Scan(&token)
	if _, e = a.Worker(ctx, token); e != nil {
		t.Fatal(e)
	}
	p, _ = a.libraryStatus(p.ID)
	if p.Total != 5*libraryPageSize || p.Checked != 0 {
		t.Fatalf("enumeration was not bounded: %+v", p)
	}
	// Restart the process and mutate the host while preserving the captured scope bound.
	dir := a.Dir
	a.Close()
	reopened, e := Open(dir, h)
	if e != nil {
		t.Fatal(e)
	}
	a.DB = reopened.DB
	h.change(Scene{ID: "10002", Title: "Added after preview"})
	h.mu.Lock()
	delete(h.scenes, "1")
	h.mu.Unlock()
	a.DB.QueryRow(`SELECT token FROM worker`).Scan(&token)
	if _, e = a.Worker(ctx, token); e != nil {
		t.Fatal(e)
	}
	if scalar(t, a, `SELECT count(*) FROM library_scenes WHERE job=?`, p.ID) != 2000 {
		t.Fatal("cursor did not resume")
	}
	if scalar(t, a, `SELECT count(*) FROM library_scenes WHERE job=? AND entity='10002'`, p.ID) != 0 {
		t.Fatal("later additions entered frozen scope")
	}
	if calls.Load() != 0 {
		t.Fatal("enumeration requested translation")
	}
	if _, e = a.LibraryCancel(ctx, p.ID); e != nil {
		t.Fatal(e)
	}
	if done, e := a.libraryStep(ctx); e != nil || done {
		t.Fatalf("cancelled preparation continued: %v %v", done, e)
	}
}

func TestLibraryCancelNativeWorkerAndExpiry(t *testing.T) {
	a, h, calls := setup(t, translated)
	ctx := context.Background()
	r, e := a.LibraryBegin(ctx, Submit{Locale: "en"})
	if e != nil {
		t.Fatal(e)
	}
	p := r.(map[string]any)["plan"].(LibraryPlan)
	var native string
	a.DB.QueryRow(`SELECT job_id FROM worker`).Scan(&native)
	h.mu.Lock()
	h.jobs[native] = "CANCELLED"
	h.mu.Unlock()
	a.Kick(ctx)
	p, _ = a.libraryStatus(p.ID)
	if p.Phase != "cancelled" {
		t.Fatal("native cancellation was not respected")
	}
	a.Kick(ctx)
	if calls.Load() != 0 {
		t.Fatal("cancel revived provider work")
	}
	q := libraryPreview(t, a)
	a.DB.Exec(`UPDATE jobs SET expires=0 WHERE id=?`, q.ID)
	got, e := a.LibraryGet(ctx, q.ID)
	if e != nil || got.(LibraryPlan).Phase != "expired" {
		t.Fatalf("expiry not exposed: %v %v", got, e)
	}
	if _, e = a.LibraryConfirm(ctx, q.ID); e == nil {
		t.Fatal("expired preview confirmed")
	}
}

func TestLibrarySchemaUpgradePreservesExistingData(t *testing.T) {
	a, h, _ := setup(t, translated)
	submit(t, a, false)
	drain(t, a)
	if _, e := a.DB.Exec(`DROP TABLE library_scenes; DROP TABLE library_plans; PRAGMA user_version=1;`); e != nil {
		t.Fatal(e)
	}
	dir := a.Dir
	a.Close()
	reopened, e := Open(dir, h)
	if e != nil {
		t.Fatal(e)
	}
	a.DB = reopened.DB
	if scalar(t, a, `PRAGMA user_version`) != 2 || scalar(t, a, `SELECT count(*) FROM translations`) != 2 {
		t.Fatal("schema upgrade lost cache")
	}
	cfg, e := a.Config()
	if e != nil || cfg.Model != "test" {
		t.Fatal("schema upgrade lost settings")
	}
	raw, _ := json.Marshal(Submit{Locale: "en", Force: true})
	if _, e = a.Handle(context.Background(), Request{Version: 1, Operation: "library.begin", Payload: raw}); e == nil {
		t.Fatal("whole-library force mode accepted")
	}
}

func TestLibraryPreparingCancellationPreservesSharedWork(t *testing.T) {
	a, _, calls := setup(t, translated)
	ctx := context.Background()
	p := libraryPreview(t, a)
	if _, err := a.LibraryConfirm(ctx, p.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.libraryStep(ctx); err != nil {
		t.Fatal(err)
	}
	if scalar(t, a, `SELECT count(*) FROM items WHERE state='queued'`) != 2 {
		t.Fatal("expected prepared fields")
	}
	// Cancelling an unrelated logical job must not cancel a preparing job's fields.
	a.DB.Exec(`INSERT INTO jobs VALUES('unrelated','queued','en','[]',0,0)`)
	if _, err := a.Cancel(ctx, "unrelated"); err != nil {
		t.Fatal(err)
	}
	if scalar(t, a, `SELECT count(*) FROM items WHERE state='queued'`) != 2 {
		t.Fatal("preparing fields lost ownership")
	}
	r, err := a.Submit(ctx, Submit{IDs: []string{"1"}, Locale: "en"})
	if err != nil {
		t.Fatal(err)
	}
	shared := r.(map[string]any)["job_id"].(string)
	if _, err = a.Cancel(ctx, p.ID); err != nil {
		t.Fatal(err)
	}
	if scalar(t, a, `SELECT count(*) FROM library_scenes WHERE job=?`, p.ID) != 0 {
		t.Fatal("cancelled plan retained ID set")
	}
	if scalar(t, a, `SELECT count(*) FROM items WHERE state='queued'`) != 2 {
		t.Fatal("cancelled shared fields")
	}
	drain(t, a)
	var state string
	a.DB.QueryRow(`SELECT state FROM jobs WHERE id=?`, shared).Scan(&state)
	if state != "succeeded" || calls.Load() != 1 {
		t.Fatalf("shared work did not finish: %s %d", state, calls.Load())
	}
}
