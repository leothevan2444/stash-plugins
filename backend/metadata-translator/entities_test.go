package translator

import (
	"context"
	"encoding/json"
	"testing"
)

func (h *fakeHost) Tags(_ context.Context, ids []string, _ json.RawMessage, _ bool) ([]Scene, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var result []Scene
	for _, id := range ids {
		if tag, ok := h.tags[id]; ok {
			tag.ID = "tag:" + id
			result = append(result, tag)
		}
	}
	return result, nil
}

func TestTagRetryAndIdentity(t *testing.T) {
	a, h, calls := setup(t, func(fields map[string]string, n int) (any, int) {
		if n == 1 {
			if len(fields) != 2 {
				t.Errorf("expected two tag fields, got %d", len(fields))
			}
			return map[string]any{"tag_1_name": map[string]string{"result": "preserve_original", "source_locale": "und"}}, 200
		}
		if len(fields) != 1 || fields["tag_1_description"] != "Description" {
			t.Error("resent successful field or exposed entity ID")
		}
		return translated(fields, n)
	})
	h.tags = map[string]Scene{"101": {Name: "Name", Description: "Description"}}
	ctx := context.Background()
	if _, err := a.Submit(ctx, Submit{Type: "tag", IDs: []string{"101", "101"}, Fields: []string{"name", "description"}, Locale: "en"}); err != nil {
		t.Fatal(err)
	}
	drain(t, a)
	if calls.Load() != 2 || scalar(t, a, "SELECT count(*) FROM translations WHERE entity='tag:101'") != 2 {
		t.Fatal("partial tag results lost")
	}
	if scalar(t, a, "SELECT attempts FROM items WHERE field='name'") != 1 {
		t.Fatal("invalid retry count")
	}
	key := Key{"tag:101", "name", Hash("Name"), "en"}
	data, _ := json.Marshal(key)
	var decoded Key
	if json.Unmarshal(data, &decoded) != nil || decoded != key {
		t.Fatalf("invalid key round trip %s", data)
	}
	h.tags["101"] = Scene{Name: "Renamed", Description: "Description"}
	preview, err := a.CleanupPreview(ctx)
	if err != nil || preview.(map[string]any)["count"] != 1 {
		t.Fatal(preview, err)
	}
}

func TestRenamedTagRejectsLateResult(t *testing.T) {
	var host *fakeHost
	a, h, _ := setup(t, func(fields map[string]string, n int) (any, int) {
		host.mu.Lock()
		host.tags["1"] = Scene{Name: "After"}
		host.mu.Unlock()
		return translated(fields, n)
	})
	host = h
	h.tags = map[string]Scene{"1": {Name: "Before"}}
	if _, err := a.Submit(context.Background(), Submit{Type: "tag", IDs: []string{"1"}, Fields: []string{"name"}, Locale: "en"}); err != nil {
		t.Fatal(err)
	}
	drain(t, a)
	if scalar(t, a, "SELECT count(*) FROM translations") != 0 || scalar(t, a, "SELECT count(*) FROM items WHERE state='stale'") != 1 {
		t.Fatal("accepted stale tag")
	}
}

func TestTagFieldDefaults(t *testing.T) {
	a, err := Open(t.TempDir(), newHost())
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	for _, tc := range []struct {
		settings string
		enabled  bool
	}{
		{"", true}, {`{"fields":["title"]}`, true}, {`{"tag_fields":[]}`, false},
	} {
		if tc.settings != "" {
			if _, err := a.DB.Exec("INSERT OR REPLACE INTO meta(key,value) VALUES('settings',?)", tc.settings); err != nil {
				t.Fatal(err)
			}
		}
		c, err := a.Config()
		if err != nil {
			t.Fatal(err)
		}
		if c.TagOnCreate || (tc.enabled && (len(c.TagFields) != 1 || c.TagFields[0] != "name")) || (!tc.enabled && len(c.TagFields) != 0) {
			t.Fatalf("settings %q: tag fields %v, on create %v", tc.settings, c.TagFields, c.TagOnCreate)
		}
	}
}
