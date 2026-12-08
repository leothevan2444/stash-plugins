package translator

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Raw values preserve provider-specific structures and integer precision.
func requestParameters(raw string) (map[string]json.RawMessage, error) {
	if strings.TrimSpace(raw) == "" {
		return map[string]json.RawMessage{}, nil
	}
	var parameters map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &parameters) != nil || parameters == nil {
		return nil, fail("invalid_parameters", "Additional request parameters must be a JSON object.")
	}
	for _, key := range []string{"model", "messages", "stream", "stream_options", "n", "tools", "tool_choice", "parallel_tool_calls", "functions", "function_call", "extra_body", "base_url", "api_key", "headers", "extra_headers"} {
		if _, exists := parameters[key]; exists {
			return nil, fail("invalid_parameters", fmt.Sprintf("Additional request parameters cannot include %q. Supply body parameters directly; connection settings, core fields and tool calls are managed separately or unsupported.", key))
		}
	}
	return parameters, nil
}
