package translator

import (
	"context"
	"encoding/json"
	"strings"
)

func (a *App) attachSceneLabels(ctx context.Context, items []map[string]any, translations bool) {
	cfg, err := a.Config()
	if err != nil {
		return
	}
	ids := make([]string, 0, len(items))
	entity := func(item map[string]any) string {
		if translations {
			return item["key"].(Key).Entity
		}
		return item["entity_id"].(string)
	}
	for _, item := range items {
		id := entity(item)
		ids = append(ids, id)
		item["scene_label"] = id
		item["scene_ref"] = map[string]string{"id": id, "code": "", "title": ""}
	}
	ids = uniqueIDs(ids)
	labels := map[string]string{}
	refs := map[string]map[string]string{}
	for start := 0; start < len(ids); start += 200 {
		batch := ids[start:min(start+200, len(ids))]
		var scenes []Scene
		if host, ok := a.Host.(interface {
			SceneLabels(context.Context, []string) ([]Scene, error)
		}); ok {
			scenes, err = host.SceneLabels(ctx, batch)
		} else {
			scenes, err = a.Host.Scenes(ctx, batch, json.RawMessage(nil))
		}
		if err != nil {
			continue
		}
		for _, scene := range scenes {
			refs[scene.ID] = map[string]string{"id": scene.ID, "code": scene.Code, "title": scene.Title}
			label := scene.ID
			if cfg.SceneLabel == "title" {
				label = scene.Title
			}
			if cfg.SceneLabel == "code" {
				label = scene.Code
			}
			if label = strings.TrimSpace(label); label != "" {
				labels[scene.ID] = label
			}
		}
	}
	for _, item := range items {
		if ref := refs[entity(item)]; ref != nil {
			item["scene_ref"] = ref
		}
		if label := labels[entity(item)]; label != "" {
			item["scene_label"] = label
		}
	}
}
