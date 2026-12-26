package translator

import "encoding/json"

type PageOptions struct {
	Type   string `json:"entity_type"`
	Page   int    `json:"page"`
	Size   int    `json:"page_size"`
	Query  string `json:"query"`
	Entity string `json:"entity_id"`
	Locale string `json:"target_locale"`
}

func pageOptions(raw json.RawMessage) (PageOptions, error) {
	p := PageOptions{Page: 1, Size: 50}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &p); err != nil {
			return p, fail("invalid_page", "Invalid pagination options.")
		}
	}
	if p.Page < 1 {
		p.Page = 1
	}
	if p.Size < 1 {
		p.Size = 50
	}
	if p.Size > 200 {
		p.Size = 200
	}
	if p.Page > 1000000 {
		return p, fail("invalid_page", "Page number is too large.")
	}
	if p.Locale != "" {
		l, e := Locale(p.Locale)
		if e != nil {
			return p, e
		}
		p.Locale = l
	}
	return p, nil
}
func paged(items any, total int, p PageOptions) any {
	return map[string]any{"items": items, "total": total, "page": p.Page, "page_size": p.Size}
}
