package translator

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"syscall"
)

// Only classified, locally authored messages cross the provider boundary.
// Provider error messages may contain credentials, request data or private URLs.
func providerHTTPError(response *http.Response, parameters map[string]json.RawMessage) *Fault {
	var envelope struct {
		Error struct {
			Code    string `json:"code"`
			Type    string `json:"type"`
			Message string `json:"message"`
			Param   string `json:"param"`
		} `json:"error"`
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, (64<<10)+1))
	if err == nil && len(raw) <= 64<<10 && json.Valid(raw) {
		_ = json.Unmarshal(raw, &envelope)
	}
	code := strings.ToLower(envelope.Error.Code)
	kind := strings.ToLower(envelope.Error.Type)
	message := strings.ToLower(envelope.Error.Message)
	hasCode := func(values ...string) bool {
		for _, value := range values {
			if code == value || kind == value {
				return true
			}
		}
		return false
	}
	status := response.StatusCode
	hint := "Check the API base URL, model and service configuration."
	switch {
	case status == http.StatusUnauthorized || hasCode("invalid_api_key", "authentication_error", "invalid_authentication"):
		hint = "Authentication failed. Check the API key and whether it has expired."
	case hasCode("insufficient_quota", "quota_exceeded", "billing_hard_limit_reached", "billing_not_active", "credit_balance_too_low"):
		hint = "The service reports insufficient quota or credit. Check account billing and usage limits."
	case status == http.StatusForbidden || hasCode("permission_denied", "insufficient_permissions"):
		hint = "Access denied. Check API key permissions, model access and service access restrictions."
	case hasCode("model_not_found", "invalid_model", "model_not_available", "unsupported_model") ||
		((status == 400 || status == 404 || status == 422) && strings.Contains(message, "model") &&
			(strings.Contains(message, "does not exist") || strings.Contains(message, "not found") || strings.Contains(message, "invalid model") || strings.Contains(message, "not available") || strings.Contains(message, "do not have access"))):
		hint = "The service reports an unavailable or inaccessible model. Check the model identifier and model access permissions, or select another model."
	case status == http.StatusTooManyRequests || hasCode("rate_limit_exceeded"):
		hint = "The service is limiting requests. Wait and retry; check rate and account usage limits."
	case status == http.StatusNotFound:
		hint = "The API endpoint or model was not found. Check the API base URL (including its API version path) and model identifier."
	case status == http.StatusMethodNotAllowed:
		hint = "The endpoint does not accept Chat Completions requests. Check the API base URL and protocol compatibility."
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		hint = "The service rejected the request. Check the model identifier, additional request parameters and Chat Completions support."
		// Display only a configured parameter's identifier, never upstream text or values.
		name := strings.SplitN(strings.SplitN(envelope.Error.Param, ".", 2)[0], "[", 2)[0]
		if _, configured := parameters[name]; configured && parameterIdentifier.MatchString(name) {
			hint = fmt.Sprintf("The service rejected additional request parameter %q. Check its value and support for the selected model.", name)
		}
	case status >= 500:
		hint = "The service or its gateway failed. Check service status and retry later."
	}
	return &Fault{Code: "provider_http", Message: fmt.Sprintf("Translation service returned HTTP %d. %s", status, hint), Retryable: status == 429 || status >= 500}
}

var parameterIdentifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)

var errProviderRedirect = errors.New("provider redirect denied")

func providerTransportError(err error) *Fault {
	hint := "The model request failed. Check server/container connectivity and proxy configuration."
	var dns *net.DNSError
	var certificate *tls.CertificateVerificationError
	var unknownAuthority x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalidCertificate x509.CertificateInvalidError
	var network net.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &network) && network.Timeout()):
		hint = "The model request timed out. Check service availability, server connectivity and the configured timeout."
	case errors.Is(err, context.Canceled):
		hint = "The model request was canceled. Retry the connection test."
	case errors.As(err, &dns):
		hint = "The API hostname could not be resolved. Check the API base URL and DNS inside the Stash server/container."
	case errors.As(err, &certificate) || errors.As(err, &unknownAuthority) || errors.As(err, &hostname) || errors.As(err, &invalidCertificate):
		hint = "TLS certificate verification failed. Check the service hostname, certificate chain and server trust store."
	case errors.Is(err, syscall.ECONNREFUSED):
		hint = "The API connection was refused. Check the hostname, port and whether the service is running and reachable from Stash."
	case errors.Is(err, errProviderRedirect):
		hint = "The service returned a redirect. Set the API base URL to the final endpoint; redirects are not followed."
	}
	return &Fault{Code: "provider_unavailable", Message: hint + " If the request reached the service, its billing outcome may be unknown.", Retryable: true}
}
