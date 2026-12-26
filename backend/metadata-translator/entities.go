package translator

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
)

// Keep Stash IDs raw at API boundaries and namespace every database key.
func isTag(id string) bool   { return strings.HasPrefix(id, "tag:") }
func rawID(id string) string { return strings.TrimPrefix(strings.TrimPrefix(id, "tag:"), "scene:") }
func kind(id string) string {
	if isTag(id) {
		return "tag"
	}
	return "scene"
}
func entityKey(t, id string) (string, error) {
	if id == "" || strings.Contains(id, ":") || (t != "" && t != "scene" && t != "tag") {
		return "", fail("invalid_key", "Invalid metadata identity.")
	}
	if t == "tag" {
		return "tag:" + id, nil
	}
	return "scene:" + id, nil
}
func tagField(f string) bool   { return f == "name" || f == "description" }
func validField(f string) bool { return tagField(f) || f == "title" || f == "details" }
func hasTags(fields []string) bool {
	for _, f := range fields {
		if tagField(f) {
			return true
		}
	}
	return false
}

type wireKey struct {
	Type   string `json:"entity_type"`
	ID     string `json:"entity_id"`
	Field  string `json:"field"`
	Hash   string `json:"source_hash"`
	Locale string `json:"target_locale"`
}

func (k Key) MarshalJSON() ([]byte, error) {
	return json.Marshal(wireKey{kind(k.Entity), rawID(k.Entity), k.Field, k.Hash, k.Locale})
}
func (k *Key) UnmarshalJSON(b []byte) error {
	var v wireKey
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	id, err := entityKey(v.Type, v.ID)
	if err == nil {
		*k = Key{id, v.Field, v.Hash, v.Locale}
	}
	return err
}

type tagReader interface {
	Tags(context.Context, []string, json.RawMessage, bool) ([]Scene, error)
}

func (a *App) tags(ctx context.Context, ids []string, filter json.RawMessage, scope bool) ([]Scene, error) {
	host, ok := a.Host.(tagReader)
	if !ok {
		return nil, fail("unsupported_scope", "Tag queries are unavailable.")
	}
	return host.Tags(ctx, ids, filter, scope)
}

// TagFilterType has no numeric ID cursor. Freeze only IDs for previews.
// Missing IDs in strict FindMany calls must not invalidate their neighbors.
func (s *Stash) Tags(ctx context.Context, ids []string, filter json.RawMessage, scope bool) ([]Scene, error) {
	var args struct {
		TagFilter any            `json:"tag_filter"`
		Filter    map[string]any `json:"filter"`
	}
	if len(filter) > 0 && json.Unmarshal(filter, &args) != nil {
		return nil, fail("invalid_filter", "Invalid tag filter.")
	}
	if args.Filter == nil {
		args.Filter = map[string]any{}
	}
	args.Filter["page"] = 1
	args.Filter["per_page"] = -1
	var out struct{ FindTags struct{ Tags []Scene } }
	fields := "id name description"
	if scope {
		fields = "id"
	}
	ids = uniqueIDs(ids)
	err := s.query(ctx, `query($ids:[ID!],$filter:FindFilterType,$tag_filter:TagFilterType){findTags(ids:$ids,filter:$filter,tag_filter:$tag_filter){tags{`+fields+`}}}`, map[string]any{"ids": ids, "filter": args.Filter, "tag_filter": args.TagFilter}, &out)
	if f, ok := err.(*Fault); ok && f.Code == "stash_missing_record" && len(ids) > 0 {
		if len(ids) == 1 {
			return nil, nil
		}
		mid := len(ids) / 2
		left, e := s.Tags(ctx, ids[:mid], filter, scope)
		if e != nil {
			return nil, e
		}
		right, e := s.Tags(ctx, ids[mid:], filter, scope)
		return append(left, right...), e
	}
	if err != nil {
		return nil, err
	}
	for i := range out.FindTags.Tags {
		out.FindTags.Tags[i].ID = "tag:" + out.FindTags.Tags[i].ID
	}
	return out.FindTags.Tags, nil
}

func (a *App) metadata(ctx context.Context, ids []string, linked bool) ([]Scene, error) {
	var scenes, tags []string
	for _, id := range uniqueIDs(ids) {
		if isTag(id) {
			tags = append(tags, rawID(id))
		} else {
			scenes = append(scenes, rawID(id))
		}
	}
	var result []Scene
	var err error
	if len(scenes) > 0 {
		if host, ok := a.Host.(*Stash); ok && linked {
			result, err = host.queryScenes(ctx, scenes, nil, "id title details tags{id name description}")
		} else {
			result, err = a.Host.Scenes(ctx, scenes, nil)
		}
		if err != nil {
			return nil, err
		}
	}
	for i := range result {
		result[i].ID = "scene:" + result[i].ID
	}
	if len(tags) > 0 {
		extra, e := a.tags(ctx, tags, nil, false)
		if e != nil {
			return nil, e
		}
		result = append(result, extra...)
	}
	return result, nil
}

func (a *App) sourcesFor(ctx context.Context, items []work) (map[string]Scene, error) {
	var ids []string
	for _, w := range items {
		ids = append(ids, w.Key.Entity)
	}
	records, e := a.metadata(ctx, ids, false)
	out := map[string]Scene{}
	for _, s := range records {
		out[s.ID] = s
	}
	return out, e
}

// Local field numbers keep Stash IDs out of provider payloads.
func (w work) modelField(i int) string {
	if !isTag(w.Key.Entity) {
		return w.Key.Field
	}
	return "tag_" + strconv.Itoa(i+1) + "_" + w.Key.Field
}
