package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUserExportRejectsWhenLocalCapacityIsFull(t *testing.T) {
	// Keep this test isolated from any earlier export attempt in the same
	// package test process and restore the global semaphore afterwards.
	for len(userExportSlots) > 0 {
		<-userExportSlots
	}
	t.Cleanup(func() {
		for len(userExportSlots) > 0 {
			<-userExportSlots
		}
	})
	for i := 0; i < maxConcurrentUserExports; i++ {
		userExportSlots <- struct{}{}
	}

	server := &server{token: "test-internal-token"}
	req := httptest.NewRequest(http.MethodPost, "/internal/exports/user.json", strings.NewReader(`{"userId":"user-123"}`))
	req.Header.Set("Authorization", "Bearer test-internal-token")
	recorder := httptest.NewRecorder()

	server.exportUserJSON(recorder, req)

	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want %d; body=%s", recorder.Code, http.StatusTooManyRequests, recorder.Body.String())
	}
}
