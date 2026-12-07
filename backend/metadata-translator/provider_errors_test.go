package translator

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"syscall"
	"testing"
)

func TestProviderHTTPDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name       string
		status     int
		body, want string
		retry      bool
	}{
		{"model code", 404, `{"error":{"code":"model_not_found","message":"private-secret"}}`, "unavailable or inaccessible model", false},
		{"model message", 400, `{"error":{"message":"The model private-secret does not exist"}}`, "unavailable or inaccessible model", false},
		{"authentication", 401, `{"error":{"message":"private-secret"}}`, "Authentication failed", false},
		{"permissions", 403, `{"error":{"code":"model_not_found"}}`, "Access denied", false},
		{"quota", 429, `{"error":{"code":"insufficient_quota","message":"private-secret"}}`, "insufficient quota", true},
		{"quota type", 400, `{"error":{"type":"billing_not_active"}}`, "insufficient quota", false},
		{"rate limit", 429, `{"error":{"message":"private-secret"}}`, "limiting requests", true},
		{"endpoint", 404, `<html>private-secret</html>`, "API endpoint or model was not found", false},
		{"method", 405, `{}`, "does not accept Chat Completions", false},
		{"bad request", 422, `{"error":{"code":"unknown","message":"private-secret"}}`, "service rejected", false},
		{"service", 503, `private-secret`, "service or its gateway failed", true},
		{"unknown", 418, `{"error":"private-secret"}`, "service configuration", false},
		{"oversized", 400, strings.Repeat("private-secret", 6000), "service rejected", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.URL.Path != "/v1/chat/completions" {
					t.Error("wrong endpoint")
				}
				var request map[string]any
				if json.NewDecoder(r.Body).Decode(&request) != nil || request["model"] != "configured-model" {
					t.Error("saved model not sent")
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			c := DefaultConfig()
			c.BaseURL = server.URL + "/v1"
			c.Model = "configured-model"
			_, err := callModel(context.Background(), c, "private-secret", "en", map[string]string{"title": "Example"})
			var fault *Fault
			if !errors.As(err, &fault) {
				t.Fatalf("expected fault: %v", err)
			}
			if !strings.Contains(fault.Message, tc.want) || !strings.Contains(fault.Message, fmt.Sprint(tc.status)) || fault.Retryable != tc.retry || calls != 1 {
				t.Fatalf("unexpected diagnostic: %+v, calls=%d", fault, calls)
			}
			if strings.Contains(fault.Message, "private-secret") || strings.Contains(fault.Message, server.URL) {
				t.Fatal("provider data leaked")
			}
		})
	}
}

func TestProviderTransportDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"timeout", context.DeadlineExceeded, "timed out"},
		{"cancel", context.Canceled, "canceled"},
		{"DNS", &net.DNSError{Err: "private-secret", Name: "private-secret"}, "hostname could not be resolved"},
		{"TLS", x509.UnknownAuthorityError{}, "TLS certificate verification failed"},
		{"refused", &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}, "connection was refused"},
		{"redirect", errProviderRedirect, "returned a redirect"},
		{"other", errors.New("private-secret"), "connectivity and proxy"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fault := providerTransportError(&url.Error{Op: "Post", URL: "https://private-secret", Err: tc.err})
			if !strings.Contains(fault.Message, tc.want) || strings.Contains(fault.Message, "private-secret") || !fault.Retryable {
				t.Fatalf("unsafe or incorrect diagnostic: %+v", fault)
			}
		})
	}
}
