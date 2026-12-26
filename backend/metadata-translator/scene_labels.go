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
			key := item["key"].(Key).Entity
			if isTag(key) {
				return key
			}
			return rawID(key)
		}
		return item["entity_id"].(string)
	}
	var tagIDs []string
	var sceneItems []map[string]any
	for _, item := range items {
		id := entity(item)
		if !isTag(id) {
			item["entity_type"] = "scene"
			item["entity_id"] = rawID(id)
			sceneItems = append(sceneItems, item)
			continue
		}
		tagIDs = append(tagIDs, rawID(id))
	}
	names := map[string]string{}
	tagIDs = uniqueIDs(tagIDs)
	for start := 0; start < len(tagIDs); start += 200 {
		tags, e := a.tags(ctx, tagIDs[start:min(start+200, len(tagIDs))], nil, false)
		if e == nil {
			for _, tag := range tags {
				names[tag.ID] = tag.Name
			}
		}
	}
	for _, item := range items {
		id := entity(item)
		if !isTag(id) {
			continue
		}
		item["entity_type"] = "tag"
		item["entity_id"] = rawID(id)
		item["tag_name"] = names[id]
	}
	items = sceneItems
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
