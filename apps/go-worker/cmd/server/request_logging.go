package main

import (
	"log/slog"
	"net/http"
	"time"
)

const slowHTTPRequestThreshold = 2 * time.Second

type statusResponseWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (w *statusResponseWriter) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	w.status = status
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusResponseWriter) Write(body []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(body)
}

// Unwrap keeps http.ResponseController support for handlers that need optional
// ResponseWriter capabilities such as Flush or deadlines.
func (w *statusResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// requestLogging intentionally records only server failures and slow requests.
// Periodic health probes and normal high-volume internal jobs stay out of logs.
func requestLogging(logger *slog.Logger, next http.Handler) http.Handler {
	if logger == nil {
		logger = slog.Default()
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		recorder := &statusResponseWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		duration := time.Since(started)
		attributes := []any{
			"method", r.Method,
			"path", r.URL.Path,
			"status", recorder.status,
			"durationMillis", duration.Milliseconds(),
		}
		if recorder.status >= http.StatusInternalServerError {
			logger.Error("HTTP request failed", attributes...)
			return
		}
		if duration >= slowHTTPRequestThreshold {
			logger.Warn("slow HTTP request", attributes...)
		}
	})
}
