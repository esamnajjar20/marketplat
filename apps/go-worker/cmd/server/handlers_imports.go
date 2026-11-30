package main

import (
	"net/http"

	"marketplat/apps/go-worker/internal/productcsv"
)

type parseProductInventoryRequest struct {
	CSV string `json:"csv"`
}

// parseProductInventoryCSV validates the entire document without writing to
// PostgreSQL. Express remains the only layer that applies product mutations,
// so store authorization, pricing invariants, stock movements, cache
// invalidation, activities and notifications keep their existing code paths.
func (s *server) parseProductInventoryCSV(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var request parseProductInventoryRequest
	if !decodeStrictJSON(w, r, 6*productcsv.MaxCSVBytes+16*1024, &request, "invalid product inventory CSV request") {
		return
	}
	if len(request.CSV) == 0 || len(request.CSV) > productcsv.MaxCSVBytes {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "CSV must be between 1 byte and 1 MiB"})
		return
	}

	// Parsing is CPU-bounded by the byte and row limits. Avoid work if the
	// caller disconnected before parsing starts.
	if err := r.Context().Err(); err != nil {
		return
	}

	result, err := productcsv.Parse(request.CSV)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, result)
}
