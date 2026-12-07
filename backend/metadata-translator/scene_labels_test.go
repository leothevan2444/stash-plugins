package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

func TestManagementSceneLabelsAndFallbacks(t *testing.T) {
	for _, mode := range []string{"id", "code", "title"} {
		t.Run(mode, func(t *testing.T) {
			app, host, _ := setup(t, translated)
			host.change(Scene{ID: "1", Code: "ABC-123", Title: "Original title", Details: "Details"})
			submit(t, app, false)
			drain(t, app)
			cfg, _ := app.Config()
			cfg.SceneLabel = mode
			raw, _ := json.Marshal(map[string]any{"config": cfg})
			if _, err := app.SaveSettings(raw); err != nil {
				t.Fatal(err)
			}
			result, err := app.Handle(context.Background(), Request{Version: 1, Operation: "translations.list", Payload: json.RawMessage(`{}`)})
			if err != nil {
				t.Fatal(err)
			}
			expected := map[string]string{"id": "1", "code": "ABC-123", "title": "Original title"}[mode]
			for _, entry := range result.(map[string]any)["items"].([]map[string]any) {
				if entry["scene_label"] != expected {
					t.Fatalf("wrong scene label: %v", entry["scene_label"])
				}
			}
			var job string
			if err := app.DB.QueryRow(`SELECT id FROM jobs WHERE state!='draft' LIMIT 1`).Scan(&job); err != nil {
				t.Fatal(err)
			}
			payload, _ := json.Marshal(map[string]string{"id": job})
			items, err := app.Handle(context.Background(), Request{Version: 1, Operation: "jobs.get", Payload: payload})
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range items.([]map[string]any) {
				if item["scene_label"] != expected {
					t.Fatalf("wrong task scene label: %v", item["scene_label"])
				}
			}
			host.change(Scene{ID: "1"})
			entries := []map[string]any{{"entity_id": "1"}, {"entity_id": "99999"}}
			app.attachSceneLabels(context.Background(), entries, false)
			if entries[0]["scene_label"] != "1" || entries[1]["scene_label"] != "99999" {
				t.Fatal("empty or missing labels must use ID")
			}
		})
	}
	cfg := DefaultConfig()
	cfg.SceneLabel = "invalid"
	if cfg.Validate() == nil {
		t.Fatal("unknown label mode accepted")
	}
}

func TestSceneLabelsUseBoundedFilterAndMinimalMetadata(t *testing.T) {
	calls := 0
	host := stashTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		var body struct {
			Query     string                     `json:"query"`
			Variables map[string]json.RawMessage `json:"variables"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Fatal("invalid body")
		}
		if string(body.Variables["ids"]) != "null" || string(body.Variables["scene_filter"]) == "null" {
			t.Error("strict IDs or unrestricted filter used")
		}
		if body.Query != `query($ids:[ID!],$scene_filter:SceneFilterType,$filter:FindFilterType){findScenes(ids:$ids,scene_filter:$scene_filter,filter:$filter){scenes{id code title}}}` {
			t.Error("requested unnecessary metadata")
		}
		fmt.Fprint(w, `{"data":{"findScenes":{"scenes":[{"id":"1","code":"ABC-123","title":"Original"}]}}}`)
	})
	scenes, err := host.SceneLabels(context.Background(), []string{"1", "1", "99999"})
	if err != nil || len(scenes) != 1 {
		t.Fatal(scenes, err)
	}
	if scenes, err = host.SceneLabels(context.Background(), []string{"invalid", "0"}); err != nil || len(scenes) != 0 || calls != 1 {
		t.Fatal("invalid IDs broadened the query")
	}
}

type countingLabelHost struct {
	*fakeHost
	batches [][]string
	fail    bool
}

func (h *countingLabelHost) SceneLabels(_ context.Context, ids []string) ([]Scene, error) {
	h.batches = append(h.batches, append([]string(nil), ids...))
	if h.fail {
		return nil, fmt.Errorf("synthetic-private-error")
	}
	result := []Scene{}
	for _, id := range ids {
		result = append(result, Scene{ID: id, Code: "CODE-" + id})
	}
	return result, nil
}
func TestSceneLabelReadsAlwaysSupplyTooltipMetadataAndFailSoft(t *testing.T) {
	app, host, _ := setup(t, translated)
	labels := &countingLabelHost{fakeHost: host}
	app.Host = labels
	items := []map[string]any{}
	for i := 1; i <= 250; i++ {
		for j := 0; j < 2; j++ {
			items = append(items, map[string]any{"entity_id": fmt.Sprint(i)})
		}
	}
	app.attachSceneLabels(context.Background(), items, false)
	if len(labels.batches) != 2 || items[0]["scene_ref"].(map[string]string)["code"] != "CODE-1" {
		t.Fatal("ID mode did not load complete tooltip metadata")
	}
	cfg, _ := app.Config()
	cfg.SceneLabel = "code"
	raw, _ := json.Marshal(map[string]any{"config": cfg})
	if _, err := app.SaveSettings(raw); err != nil {
		t.Fatal(err)
	}
	app.attachSceneLabels(context.Background(), items, false)
	if len(labels.batches) != 4 || len(labels.batches[0]) != 200 || len(labels.batches[1]) != 50 || items[0]["scene_label"] != "CODE-1" {
		t.Fatal("label reads were not deduplicated and batched")
	}
	labels.fail = true
	app.attachSceneLabels(context.Background(), items, false)
	for _, item := range items {
		if item["scene_label"] != item["entity_id"] || item["scene_ref"].(map[string]string)["id"] != item["entity_id"] {
			t.Fatal("read failure did not fall back to ID")
		}
	}
}
