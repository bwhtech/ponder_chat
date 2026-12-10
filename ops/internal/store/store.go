// Package store keeps ponder-ops history (backups, restore tests, deploys,
// sentinel state) in a local SQLite database (ops.db) using the pure-Go
// modernc.org/sqlite driver.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	_ "modernc.org/sqlite" // registers the "sqlite" driver
)

// ErrNotFound is returned when a row does not exist.
var ErrNotFound = errors.New("store: not found")

// ErrDeployInProgress is returned by TryStartDeployRun when a deploy for the
// same target is already running.
var ErrDeployInProgress = errors.New("store: a deploy is already running for this target")

// Run statuses shared by backup runs, restore tests and deploy runs.
const (
	StatusRunning    = "running"
	StatusOK         = "ok"
	StatusFailed     = "failed"
	StatusRolledBack = "rolled_back"
)

const (
	defaultListLimit = 50
	maxListLimit     = 1000
)

// Store is the ops.db handle. It is safe for concurrent use.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// Open opens (creating if needed) the SQLite database at dbPath in WAL mode
// with foreign keys on and a 5s busy timeout, and applies migrations.
func Open(dbPath string) (*Store, error) {
	if dbPath == "" {
		return nil, errors.New("store: empty database path")
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		return nil, fmt.Errorf("store: create data dir: %w", err)
	}
	// _txlock=immediate takes the write lock at BEGIN, so read-then-write
	// transactions (TryStartDeployRun) cannot race or hit SQLITE_BUSY on
	// lock upgrade.
	dsn := "file:" + dbPath +
		"?_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open %s: %w", dbPath, err)
	}
	s := &Store{db: db, now: time.Now}
	if err := s.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

// Close closes the database.
func (s *Store) Close() error {
	return s.db.Close()
}

// Ping checks the database is reachable.
func (s *Store) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

var migrations = []string{
	// v1: initial schema from docs/ops-console-plan.md.
	`
create table if not exists backup_runs (
	id text primary key,
	started_at text not null,
	finished_at text,
	trigger text not null,
	status text not null,
	local_path text,
	s3_keys text not null default '[]',
	tiers text not null default '[]',
	unencrypted_bytes integer,
	encrypted_bytes integer,
	sha256 text,
	release_version text,
	error text
);
create index if not exists backup_runs_started_at on backup_runs (started_at);

create table if not exists restore_tests (
	id text primary key,
	started_at text not null,
	finished_at text,
	backup_source text not null,
	status text not null,
	threads_count integer,
	users_count integer,
	workspaces_count integer,
	error text
);
create index if not exists restore_tests_started_at on restore_tests (started_at);

create table if not exists deploy_runs (
	id text primary key,
	started_at text not null,
	finished_at text,
	actor text not null,
	target text not null,
	from_version text,
	to_version text not null,
	status text not null,
	pre_backup_id text references backup_runs (id),
	steps_json text not null default '[]',
	error text
);
create index if not exists deploy_runs_started_at on deploy_runs (started_at);
-- At most one running deploy per target, enforced by the database too (v3 makes it one across targets).
create unique index if not exists deploy_runs_one_running on deploy_runs (target) where status = 'running';

create table if not exists sentinel_checks (
	check_key text primary key,
	status text not null,
	message text not null default '',
	checked_at text not null,
	failing_since text,
	last_alerted_at text
);

create table if not exists sentinel_events (
	id integer primary key autoincrement,
	created_at text not null,
	check_key text not null,
	event_type text not null,
	message text not null
);
create index if not exists sentinel_events_created_at on sentinel_events (created_at);
`,
	// v2: restore tests also count memories (docs/ops-console-plan.md, "Restore test").
	`alter table restore_tests add column memories_count integer;`,
	// v3: one running deploy across all targets. A ponder-ops self-update
	// restarts the console, so it must never overlap a Ponder Chat deploy.
	// Migrations run when ops.db opens, before any job starts, so a row still
	// "running" belongs to a process that is gone (as FailInterruptedRuns);
	// under the v1 per-target lock there may be one per target.
	`
update deploy_runs set status = 'failed', finished_at = coalesce(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	error = coalesce(nullif(error, ''), 'interrupted: ponder-ops restarted before this finished')
where status = 'running';
drop index if exists deploy_runs_one_running;
create unique index deploy_runs_one_running on deploy_runs ((1)) where status = 'running';
`,
	// v4: persist the last synced GitHub Releases list so the console and
	// deploys degrade gracefully when GitHub is rate-limited or unreachable.
	`
create table if not exists github_release_cache (
	id integer primary key check (id = 1),
	releases_json text not null,
	synced_at text not null
);
`,
}

// migrate applies pending migrations, tracked in PRAGMA user_version.
func (s *Store) migrate(ctx context.Context) error {
	var version int
	if err := s.db.QueryRowContext(ctx, "pragma user_version").Scan(&version); err != nil {
		return fmt.Errorf("store: read schema version: %w", err)
	}
	for i := version; i < len(migrations); i++ {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("store: begin migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, migrations[i]); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("pragma user_version = %d", i+1)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: set schema version %d: %w", i+1, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("store: commit migration %d: %w", i+1, err)
		}
	}
	return nil
}

// FailInterruptedRuns marks rows still "running" from a previous process as
// failed. Call it once at startup, before any job starts, so a crash or
// restart cannot leave a deploy lock held forever.
func (s *Store) FailInterruptedRuns(ctx context.Context) (int64, error) {
	now := formatTime(s.now())
	const msg = "interrupted: ponder-ops restarted before this finished"
	var total int64
	for _, table := range []string{"backup_runs", "restore_tests", "deploy_runs"} {
		res, err := s.db.ExecContext(ctx,
			"update "+table+" set status = ?, finished_at = ?, error = coalesce(nullif(error, ''), ?) where status = ?",
			StatusFailed, now, msg, StatusRunning)
		if err != nil {
			return total, fmt.Errorf("store: fail interrupted %s: %w", table, err)
		}
		n, _ := res.RowsAffected()
		total += n
	}
	return total, nil
}

// --- helpers ---------------------------------------------------------------

// timeLayout is fixed-width UTC (always 9 fractional digits) so timestamps
// sort correctly as text in SQL "order by".
const timeLayout = "2006-01-02T15:04:05.000000000Z07:00"

func formatTime(t time.Time) string {
	return t.UTC().Format(timeLayout)
}

func nullTime(t *time.Time) sql.NullString {
	if t == nil || t.IsZero() {
		return sql.NullString{}
	}
	return sql.NullString{String: formatTime(*t), Valid: true}
}

func parseTime(s string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("store: bad timestamp %q: %w", s, err)
	}
	return t, nil
}

func parseNullTime(ns sql.NullString) (*time.Time, error) {
	if !ns.Valid || ns.String == "" {
		return nil, nil
	}
	t, err := parseTime(ns.String)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func nullString(s string) sql.NullString {
	return sql.NullString{String: s, Valid: s != ""}
}

func nullInt(n *int64) sql.NullInt64 {
	if n == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *n, Valid: true}
}

func intPtr(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	v := n.Int64
	return &v
}

func newID() string {
	if id, err := uuid.NewV7(); err == nil {
		return id.String()
	}
	return uuid.NewString()
}

func clampLimit(limit int) int {
	switch {
	case limit <= 0:
		return defaultListLimit
	case limit > maxListLimit:
		return maxListLimit
	default:
		return limit
	}
}

func requireOneRow(res sql.Result) error {
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

type scanner interface {
	Scan(dest ...any) error
}
