package main

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequestLoggingRecordsServerErrorsWithoutQueryString(t *testing.T) {
	var output bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&output, nil))
	handler := requestLogging(logger, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusInternalServerError, "internal error")
	}))
	req := httptest.NewRequest(http.MethodGet, "/internal/jobs/run?token=must-not-be-logged", nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)

	logged := output.String()
	if !strings.Contains(logged, "HTTP request failed") || !strings.Contains(logged, "/internal/jobs/run") {
		t.Fatalf("expected failure log with request path, got %q", logged)
	}
	if strings.Contains(logged, "must-not-be-logged") || strings.Contains(logged, "token=") {
		t.Fatalf("query string must not be logged: %q", logged)
	}
}

func TestRequestLoggingSkipsSuccessfulFastRequests(t *testing.T) {
	var output bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&output, nil))
	handler := requestLogging(logger, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if output.Len() != 0 {
		t.Fatalf("successful fast request should not be logged, got %q", output.String())
	}
}
