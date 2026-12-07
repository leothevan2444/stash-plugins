package translator

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

func listModels(ctx context.Context, c Config, key string) ([]string, error) {
	if c.BaseURL == "" {
		return nil, fail("not_configured", "Configure the API base URL before fetching models.")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(c.Timeout)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/models", nil)
	if err != nil {
		return nil, fail("invalid_settings", "Invalid API base URL.")
	}
	req.Header.Set("Accept", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	response, err := newProviderClient().Do(req)
	if err != nil {
		return nil, fail("models_unavailable", "Could not fetch models from the service. You can still enter a model manually.")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fail("models_http", fmt.Sprintf("Model listing returned HTTP %d. You can still enter a model manually.", response.StatusCode))
	}
	const limit = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(raw) > limit {
		return nil, fail("models_invalid_output", "The model list could not be read or exceeded the size limit.")
	}
	var envelope struct {
		Data []json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.Data == nil {
		return nil, fail("models_invalid_output", "The service did not return an OpenAI-compatible model list. You can still enter a model manually.")
	}
	seen := map[string]bool{}
	for _, raw := range envelope.Data {
		var entry struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(raw, &entry) != nil {
			continue
		}
		if id := strings.TrimSpace(entry.ID); id != "" {
			seen[id] = true
		}
	}
	models := make([]string, 0, len(seen))
	for id := range seen {
		models = append(models, id)
	}
	sort.Strings(models)
	return models, nil
}
