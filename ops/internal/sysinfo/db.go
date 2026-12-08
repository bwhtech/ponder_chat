package sysinfo

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DB runs read-only queries on Ponder Chat's Postgres. *pgxpool.Pool is one.
type DB interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// OpenDB makes a small pool for dsn (the ponder_backup role). It does not
// connect until the first query, so ponder-ops starts while Postgres is down.
// Every session is read-only and uses UTC, so "today" is the UTC day as in
// sentinel.sh's queries.
func OpenDB(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("sysinfo: parse db_dsn: %w", err)
	}
	cfg.MaxConns = 4
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.ConnConfig.ConnectTimeout = 5 * time.Second
	params := cfg.ConnConfig.RuntimeParams
	params["default_transaction_read_only"] = "on"
	params["application_name"] = "ponder-ops"
	params["timezone"] = "UTC"
	params["statement_timeout"] = "10000"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("sysinfo: open db: %w", err)
	}
	return pool, nil
}

// DBStats is what ponder-ops reads from Ponder Chat's database. Ok is false
// when the database is not configured or does not answer.
type DBStats struct {
	OK         bool   `json:"ok"`
	SizeBytes  int64  `json:"sizeBytes"`
	ActiveRuns int64  `json:"activeRuns"`
	Users      int64  `json:"users"`
	Threads    int64  `json:"threads"`
	Workspaces int64  `json:"workspaces"`
	PGVersion  string `json:"pgVersion,omitempty"`
	Error      string `json:"error,omitempty"`
}

// The queries behind DBStats, in one round trip.
const dbStatsSQL = `select
	pg_database_size(current_database()),
	(select count(*) from thread_runs where finished_at is null),
	(select count(*) from users),
	(select count(*) from threads),
	(select count(*) from workspaces),
	current_setting('server_version')`

// DBStats reads the database size, unfinished thread runs, and the users,
// threads and workspaces counts. It never fails: a missing or unreachable
// database gives OK false with the reason in Error.
func (c *Collector) DBStats(ctx context.Context) DBStats {
	if c.DB == nil {
		return DBStats{Error: ErrNoDB.Error()}
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var s DBStats
	err := c.DB.QueryRow(ctx, dbStatsSQL).Scan(&s.SizeBytes, &s.ActiveRuns, &s.Users, &s.Threads, &s.Workspaces, &s.PGVersion)
	if err != nil {
		return DBStats{Error: err.Error()}
	}
	s.OK = true
	return s
}
