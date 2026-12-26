package translator

import (
	"context"
	"reflect"
	"testing"
)

func TestDeleteSceneScopeFallbackAndOriginals(t *testing.T) {
	app, host, _ := setup(t, translated)
	host.change(Scene{ID: "2", Title: "Another", Details: "Details"})
	for _, s := range []Submit{{IDs: []string{"1", "2"}, Locale: "en"}, {IDs: []string{"1"}, Locale: "zh-Hant"}} {
		if _, err := app.Submit(context.Background(), s); err != nil {
			t.Fatal(err)
		}
		drain(t, app)
	}
	before := host.scenes["1"]
	if _, err := app.DeleteScene(context.Background(), "scene:1", "en-GB"); err != nil {
		t.Fatal(err)
	}
	if scalar(t, app, `SELECT count(*) FROM translations WHERE entity='scene:1' AND locale='en'`) != 0 || scalar(t, app, `SELECT count(*) FROM translations WHERE entity='scene:2'`) != 2 || scalar(t, app, `SELECT count(*) FROM translations WHERE entity='scene:1' AND locale='zh-Hant'`) != 2 {
		t.Fatal("scene deletion crossed scene/language boundary")
	}
	if !reflect.DeepEqual(host.scenes["1"], before) {
		t.Fatal("original metadata changed")
	}
	if _, err := app.DeleteScene(context.Background(), "", "en"); err == nil {
		t.Fatal("empty scene ID accepted")
	}
}

func TestDeleteSceneCancelsInFlightAndProgressDoesNotLeakMetadata(t *testing.T) {
	app, _, _ := setup(t, translated)
	job := submit(t, app, false)
	if _, err := app.DeleteScene(context.Background(), "scene:1", "en"); err != nil {
		t.Fatal(err)
	}
	drain(t, app)
	if scalar(t, app, `SELECT count(*) FROM translations`) != 0 {
		t.Fatal("canceled work recreated deleted translations")
	}
	items, err := app.JobItems(job)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items.([]map[string]any) {
		if item["state"] != "cancelled" {
			t.Fatal(item)
		}
	}
	submit(t, app, false)
	progress := []float64{}
	app.Progress = func(value float64) { progress = append(progress, value) }
	drain(t, app)
	if len(progress) < 3 || progress[0] != 0 || progress[len(progress)-1] != 1 {
		t.Fatal("native progress was not emitted")
	}
	for _, value := range progress {
		if value < 0 || value > 1 {
			t.Fatal("invalid native progress", value)
		}
	}
}
