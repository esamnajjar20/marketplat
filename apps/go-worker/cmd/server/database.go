package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// openDatabase opens the pgx-backed pool and verifies connectivity before the
// worker starts accepting traffic.
func openDatabase(cfg config) (*sql.DB, error) {
	db, err := sql.Open("pgx", cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	db.SetMaxOpenConns(cfg.MaxOpenConns)
	// BANDWIDTH-01: with MaxIdleConns=1, every extra concurrent worker connection was
	// closed after use and reopened (TLS + auth + re-prepare) on the next poll.
	// Keep as many idle connections as workers can need, capped at 4.
	idleConns := cfg.MaxOpenConns
	if idleConns > 4 {
		idleConns = 4
	}
	if idleConns < 1 {
		idleConns = 1
	}
	db.SetMaxIdleConns(idleConns)
	// BANDWIDTH-02: idle polling can now be 60-120s apart. A 2-minute idle limit would
	// close and reopen connections (TLS + auth handshake, several KB each), so keep
	// them for 5 minutes, comfortably below typical managed-Postgres idle cutoffs.
	db.SetConnMaxIdleTime(5 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("database health check failed: %w", err)
	}
	return db, nil
}

// Prisma-specific query parameters are not PostgreSQL runtime parameters and
// must not be forwarded to pgx. Keep normal PostgreSQL options such as sslmode.
func normalizeDatabaseURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if u.Scheme != "postgres" && u.Scheme != "postgresql" {
		return "", errors.New("DATABASE_URL must use postgres:// or postgresql://")
	}
	query := u.Query()
	for _, key := range []string{"connection_limit", "pool_timeout", "pgbouncer", "schema", "sslaccept"} {
		query.Del(key)
	}
	// Preserve a caller-supplied label so separate deployments can be attributed
	// independently; otherwise give this worker a stable PostgreSQL application name.
	if strings.TrimSpace(query.Get("application_name")) == "" {
		query.Set("application_name", "marketplat-go-worker")
	}
	u.RawQuery = query.Encode()
	return u.String(), nil
}
