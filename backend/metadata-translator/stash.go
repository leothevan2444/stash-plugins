package translator

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Stash struct {
	Connection Connection
	Client     *http.Client
}

func (s *Stash) query(ctx context.Context, q string, v any, out any) error {
	host := s.Connection.Host
	if host == "" || host == "0.0.0.0" {
		host = "127.0.0.1"
	}
	if host == "::" {
		host = "::1"
	}
	scheme := s.Connection.Scheme
	if scheme == "" {
		scheme = "http"
	}
	body, _ := json.Marshal(map[string]any{"query": q, "variables": v})
	req, err := http.NewRequestWithContext(ctx, "POST", scheme+"://"+net.JoinHostPort(host, strconv.Itoa(s.Connection.Port))+"/graphql", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if s.Connection.SessionCookie != nil {
		req.AddCookie(s.Connection.SessionCookie)
	}
	c := s.Client
	if c == nil {
		c = &http.Client{Timeout: 30 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return fail("stash_unavailable", "Cannot reach Stash.")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		message := fmt.Sprintf("Stash returned HTTP %d. Check Stash server availability and plugin session permissions.", res.StatusCode)
		if res.StatusCode == 401 || res.StatusCode == 403 {
			message = fmt.Sprintf("Stash returned HTTP %d. The plugin session is not authorized; sign in again and reload the page.", res.StatusCode)
		}
		return fail("stash_http", message)
	}
	var envelope struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(&envelope) != nil {
		return fail("stash_invalid_response", "Stash returned an invalid GraphQL response. Check the server and proxy configuration.")
	}
	for _, graphError := range envelope.Errors {
		message := strings.ToLower(graphError.Message)
		switch {
		case strings.Contains(message, "duplicate id found"):
			return fail("stash_duplicate_ids", "Stash rejected duplicate scene IDs. Reload the plugin; if this persists, report the operation that failed.")
		case strings.Contains(message, "cannot query field"), strings.Contains(message, "unknown argument"), strings.Contains(message, "unknown type"):
			return fail("stash_incompatible", "Stash rejected the GraphQL query schema. Check that this plugin supports the installed Stash API.")
		case strings.Contains(message, "not found"), strings.Contains(message, "does not exist"):
			return fail("stash_missing_record", "A requested Stash record could not be found. It may have been deleted; reopen the task or scene and try again.")
		}
	}
	if len(envelope.Errors) > 0 {
		return fail("stash_error", "Stash rejected the GraphQL operation. Check the Stash server logs for the corresponding request.")
	}
	if len(envelope.Data) == 0 || string(envelope.Data) == "null" {
		return fail("stash_invalid_response", "Stash returned no GraphQL data. Check the server logs and plugin session.")
	}

	if err := json.Unmarshal(envelope.Data, out); err != nil {
		return fail("stash_invalid_response", "Stash returned unexpected GraphQL data. Check plugin compatibility with the installed Stash API.")
	}
	return nil
}
func (s *Stash) Scenes(ctx context.Context, ids []string, filter json.RawMessage) ([]Scene, error) {
	return s.queryScenes(ctx, ids, filter, "id title details")
}
func (s *Stash) SceneScope(ctx context.Context, ids []string, filter json.RawMessage) ([]Scene, error) {
	return s.queryScenes(ctx, ids, filter, "id")
}
func (s *Stash) queryScenes(ctx context.Context, ids []string, filter json.RawMessage, fields string) ([]Scene, error) {
	var scope struct {
		SceneFilter any            `json:"scene_filter"`
		Filter      map[string]any `json:"filter"`
	}
	if len(filter) > 0 {
		if json.Unmarshal(filter, &scope) != nil {
			return nil, fail("invalid_filter", "Invalid scene filter.")
		}
	}
	if scope.Filter == nil {
		scope.Filter = map[string]any{}
	}
	scope.Filter["per_page"] = -1
	scope.Filter["page"] = 1
	scope.Filter["sort"] = "id"
	scope.Filter["direction"] = "ASC"
	var out struct {
		FindScenes struct {
			Scenes []Scene `json:"scenes"`
		} `json:"findScenes"`
	}
	err := s.query(ctx, `query($ids:[ID!],$scene_filter:SceneFilterType,$filter:FindFilterType){findScenes(ids:$ids,scene_filter:$scene_filter,filter:$filter){scenes{`+fields+`}}}`, map[string]any{"ids": uniqueIDs(ids), "scene_filter": scope.SceneFilter, "filter": scope.Filter}, &out)
	return out.FindScenes.Scenes, err
}
func (s *Stash) Schedule(ctx context.Context, token string) (string, error) {
	var out struct {
		ID string `json:"runPluginTask"`
	}
	err := s.query(ctx, `mutation($args:Map!,$description:String!){runPluginTask(plugin_id:"metadata-translator",task_name:"Resume translation queue",description:$description,args_map:$args)}`, map[string]any{"description": "Metadata Translator " + token, "args": map[string]any{"version": 1, "operation": "worker", "payload": map[string]any{"token": token}}}, &out)
	return out.ID, err
}
func (s *Stash) Job(ctx context.Context, id string) (string, string, error) {
	var out struct {
		Job *struct {
			Status      string `json:"status"`
			Description string `json:"description"`
		} `json:"findJob"`
	}
	err := s.query(ctx, `query($input:FindJobInput!){findJob(input:$input){status description}}`, map[string]any{"input": map[string]string{"id": id}}, &out)
	if err != nil {
		return "", "", err
	}
	if out.Job == nil {
		return "MISSING", "", nil
	}
	return out.Job.Status, out.Job.Description, nil
}
func (s *Stash) Enabled(ctx context.Context) (bool, error) {
	var out struct {
		Plugins []struct {
			ID      string `json:"id"`
			Enabled bool   `json:"enabled"`
		} `json:"plugins"`
	}
	err := s.query(ctx, `{plugins{id enabled}}`, nil, &out)
	for _, p := range out.Plugins {
		if p.ID == "metadata-translator" {
			return p.Enabled, err
		}
	}
	return false, fmt.Errorf("plugin not loaded")
}

// Filter by IDs without strict FindMany semantics: deleted scenes simply vanish.
func (s *Stash) SceneLabels(ctx context.Context, ids []string) ([]Scene, error) {
	var filter map[string]any
	for _, id := range uniqueIDs(ids) {
		number, err := strconv.ParseInt(id, 10, 32)
		if err != nil || number < 1 {
			continue
		}
		next := map[string]any{"id": map[string]any{"value": number, "modifier": "EQUALS"}}
		if filter != nil {
			next["OR"] = filter
		}
		filter = next
	}
	if filter == nil {
		return []Scene{}, nil
	}
	raw, _ := json.Marshal(map[string]any{"scene_filter": filter})
	return s.queryScenes(ctx, nil, raw, "id code title")
}

// LibraryMaxID and LibraryPage use a numeric ID cursor rather than offset pages.
// A captured upper bound excludes later additions; deletions cannot shift pages.
func (s *Stash) LibraryMaxID(ctx context.Context) (string, error) {
	var out struct {
		FindScenes struct {
			Scenes []Scene `json:"scenes"`
		} `json:"findScenes"`
	}
	err := s.query(ctx, `{findScenes(filter:{per_page:1,sort:"id",direction:DESC}){scenes{id}}}`, nil, &out)
	if err != nil {
		return "", err
	}
	if len(out.FindScenes.Scenes) == 0 {
		return "0", nil
	}
	return out.FindScenes.Scenes[0].ID, nil
}
func (s *Stash) LibraryPage(ctx context.Context, after, upper string, limit int) ([]Scene, error) {
	lo, e := strconv.Atoi(after)
	if e != nil {
		return nil, fail("invalid_cursor", "Invalid library cursor.")
	}
	hi, e := strconv.Atoi(upper)
	if e != nil {
		return nil, e
	}
	var out struct {
		FindScenes struct {
			Scenes []Scene `json:"scenes"`
		} `json:"findScenes"`
	}
	err := s.query(ctx, `query($filter:FindFilterType,$scene_filter:SceneFilterType){findScenes(filter:$filter,scene_filter:$scene_filter){scenes{id}}}`, map[string]any{"filter": map[string]any{"per_page": limit, "page": 1, "sort": "id", "direction": "ASC"}, "scene_filter": map[string]any{"id": map[string]any{"value": lo, "modifier": "GREATER_THAN"}, "NOT": map[string]any{"id": map[string]any{"value": hi, "modifier": "GREATER_THAN"}}}}, &out)
	return out.FindScenes.Scenes, err
}
