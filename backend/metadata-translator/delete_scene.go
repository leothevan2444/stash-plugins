package translator

import (
	"context"
	"strings"
)

func (a *App) DeleteScene(ctx context.Context, entity, target string) (any, error) {
	entity = strings.TrimSpace(entity)
	if entity == "" {
		return nil, fail("invalid_request", "A scene ID is required.")
	}
	locale, err := Locale(target)
	if err != nil {
		return nil, err
	}
	rows, err := a.DB.Query(`SELECT entity,field,hash,locale FROM translations WHERE entity=? AND locale IN (?,?) UNION SELECT entity,field,hash,locale FROM items WHERE entity=? AND locale IN (?,?) AND state IN ('queued','running')`, entity, locale, NeutralLocale(locale), entity, locale, NeutralLocale(locale))
	if err != nil {
		return nil, err
	}
	keys := []Key{}
	for rows.Next() {
		var key Key
		if err = rows.Scan(&key.Entity, &key.Field, &key.Hash, &key.Locale); err != nil {
			rows.Close()
			return nil, err
		}
		keys = append(keys, key)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	return a.deleteKeys(ctx, keys)
}
