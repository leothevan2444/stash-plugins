package translator

import (
	"context"
	"encoding/json"
	"testing"
)

func TestImportOptInAndDedupe(t *testing.T) {
	a, host, _ := setup(t, translated)
	c, _ := a.Config()
	if c.OnCreate {
		t.Fatal("unexpected opt-in")
	}
	if err := a.OnCreate("51", Connection{}, false); err != nil {
		t.Fatal(err)
	}
	count := func(want int) {
		var n int
		if err := a.DB.QueryRow("SELECT count(*) FROM meta WHERE key GLOB 'ingest:*'").Scan(&n); err != nil || n != want {
			t.Fatal(err, n)
		}
	}
	count(0)
	save := func(enabled bool) {
		c.OnCreate = enabled
		c.Auto = false
		c.Language = "en"
		c.Fields = []string{"title"}
		raw, _ := json.Marshal(map[string]any{"config": c})
		if _, err := a.SaveSettings(raw); err != nil {
			t.Fatal(err)
		}
	}
	save(true)
	host.change(Scene{ID: "51", Title: "Synthetic title", Details: "Excluded"})
	for range 2 {
		a.DB.Exec("INSERT INTO meta VALUES('ingest:51','51')")
		if err := a.importNewScenes(context.Background(), c); err != nil {
			t.Fatal(err)
		}
		count(0)
	}
	var items int
	if err := a.DB.QueryRow("SELECT count(*) FROM items WHERE entity='scene:51'").Scan(&items); err != nil || items != 1 {
		t.Fatal(err, items)
	}
	a.DB.Exec("INSERT INTO meta VALUES('ingest:52','52')")
	save(false)
	count(0)
}
