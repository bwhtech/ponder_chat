package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Backup triggers.
const (
	TriggerScheduled = "scheduled"
	TriggerManual    = "manual"
	TriggerPreUpdate = "pre-update"
)

// BackupRun is one pg_dump + encrypt + upload attempt.
type BackupRun struct {
	ID               string     `json:"id"`
	StartedAt        time.Time  `json:"startedAt"`
	FinishedAt       *time.Time `json:"finishedAt,omitempty"`
	Trigger          string     `json:"trigger"`
	Status           string     `json:"status"`
	LocalPath        string     `json:"localPath,omitempty"`
	S3Keys           []string   `json:"s3Keys"`
	Tiers            []string   `json:"tiers"`
	UnencryptedBytes *int64     `json:"unencryptedBytes,omitempty"`
	EncryptedBytes   *int64     `json:"encryptedBytes,omitempty"`
	SHA256           string     `json:"sha256,omitempty"`
	ReleaseVersion   string     `json:"releaseVersion,omitempty"`
	Error            string     `json:"error,omitempty"`
}

// RestoreTest is one restore of a dump into the scratch database.
type RestoreTest struct {
	ID              string     `json:"id"`
	StartedAt       time.Time  `json:"startedAt"`
	FinishedAt      *time.Time `json:"finishedAt,omitempty"`
	BackupSource    string     `json:"backupSource"`
	Status          string     `json:"status"`
	ThreadsCount    *int64     `json:"threadsCount,omitempty"`
	UsersCount      *int64     `json:"usersCount,omitempty"`
	WorkspacesCount *int64     `json:"workspacesCount,omitempty"`
	MemoriesCount   *int64     `json:"memoriesCount,omitempty"`
	Error           string     `json:"error,omitempty"`
}

// CreateBackupRun inserts run. Empty ID, StartedAt and Status are filled in
// (new UUIDv7, now, "running") and written back to run.
func (s *Store) CreateBackupRun(ctx context.Context, run *BackupRun) error {
	if run.Trigger == "" {
		return errors.New("store: backup run trigger is required")
	}
	if run.ID == "" {
		run.ID = newID()
	}
	if run.StartedAt.IsZero() {
		run.StartedAt = s.now()
	}
	if run.Status == "" {
		run.Status = StatusRunning
	}
	s3Keys, tiers, err := encodeLists(run.S3Keys, run.Tiers)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `
insert into backup_runs (id, started_at, finished_at, trigger, status, local_path, s3_keys, tiers,
	unencrypted_bytes, encrypted_bytes, sha256, release_version, error)
values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		run.ID, formatTime(run.StartedAt), nullTime(run.FinishedAt), run.Trigger, run.Status,
		nullString(run.LocalPath), s3Keys, tiers, nullInt(run.UnencryptedBytes), nullInt(run.EncryptedBytes),
		nullString(run.SHA256), nullString(run.ReleaseVersion), nullString(run.Error))
	if err != nil {
		return fmt.Errorf("store: create backup run: %w", err)
	}
	return nil
}

// UpdateBackupRun overwrites every mutable field of the run with run.ID.
func (s *Store) UpdateBackupRun(ctx context.Context, run BackupRun) error {
	s3Keys, tiers, err := encodeLists(run.S3Keys, run.Tiers)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `
update backup_runs set finished_at = ?, status = ?, local_path = ?, s3_keys = ?, tiers = ?,
	unencrypted_bytes = ?, encrypted_bytes = ?, sha256 = ?, release_version = ?, error = ?
where id = ?`,
		nullTime(run.FinishedAt), run.Status, nullString(run.LocalPath), s3Keys, tiers,
		nullInt(run.UnencryptedBytes), nullInt(run.EncryptedBytes), nullString(run.SHA256),
		nullString(run.ReleaseVersion), nullString(run.Error), run.ID)
	if err != nil {
		return fmt.Errorf("store: update backup run: %w", err)
	}
	return requireOneRow(res)
}

const backupColumns = `id, started_at, finished_at, trigger, status, local_path, s3_keys, tiers,
	unencrypted_bytes, encrypted_bytes, sha256, release_version, error`

// GetBackupRun returns the run with id, or ErrNotFound.
func (s *Store) GetBackupRun(ctx context.Context, id string) (BackupRun, error) {
	return scanBackupRun(s.db.QueryRowContext(ctx, "select "+backupColumns+" from backup_runs where id = ?", id))
}

// ListBackupRuns returns the newest runs first.
func (s *Store) ListBackupRuns(ctx context.Context, limit int) ([]BackupRun, error) {
	rows, err := s.db.QueryContext(ctx,
		"select "+backupColumns+" from backup_runs order by started_at desc, id desc limit ?", clampLimit(limit))
	if err != nil {
		return nil, fmt.Errorf("store: list backup runs: %w", err)
	}
	defer rows.Close()
	runs := []BackupRun{}
	for rows.Next() {
		run, err := scanBackupRun(rows)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

// LatestSuccessfulBackupRun returns the newest run with status "ok", or
// ErrNotFound.
func (s *Store) LatestSuccessfulBackupRun(ctx context.Context) (BackupRun, error) {
	return scanBackupRun(s.db.QueryRowContext(ctx,
		"select "+backupColumns+" from backup_runs where status = ? order by started_at desc, id desc limit 1", StatusOK))
}

func scanBackupRun(row scanner) (BackupRun, error) {
	var (
		run                                 BackupRun
		startedAt, s3Keys, tiers            string
		finishedAt, localPath, sha, release sql.NullString
		errText                             sql.NullString
		unencrypted, encrypted              sql.NullInt64
	)
	err := row.Scan(&run.ID, &startedAt, &finishedAt, &run.Trigger, &run.Status, &localPath, &s3Keys, &tiers,
		&unencrypted, &encrypted, &sha, &release, &errText)
	if errors.Is(err, sql.ErrNoRows) {
		return run, ErrNotFound
	}
	if err != nil {
		return run, fmt.Errorf("store: scan backup run: %w", err)
	}
	if run.StartedAt, err = parseTime(startedAt); err != nil {
		return run, err
	}
	if run.FinishedAt, err = parseNullTime(finishedAt); err != nil {
		return run, err
	}
	if err := json.Unmarshal([]byte(s3Keys), &run.S3Keys); err != nil {
		return run, fmt.Errorf("store: decode s3_keys: %w", err)
	}
	if err := json.Unmarshal([]byte(tiers), &run.Tiers); err != nil {
		return run, fmt.Errorf("store: decode tiers: %w", err)
	}
	run.LocalPath, run.SHA256, run.ReleaseVersion, run.Error = localPath.String, sha.String, release.String, errText.String
	run.UnencryptedBytes, run.EncryptedBytes = intPtr(unencrypted), intPtr(encrypted)
	return run, nil
}

func encodeLists(lists ...[]string) (string, string, error) {
	out := make([]string, len(lists))
	for i, list := range lists {
		if list == nil {
			list = []string{}
		}
		b, err := json.Marshal(list)
		if err != nil {
			return "", "", fmt.Errorf("store: encode list: %w", err)
		}
		out[i] = string(b)
	}
	return out[0], out[1], nil
}

// CreateRestoreTest inserts test. Empty ID, StartedAt and Status are filled in
// and written back to test.
func (s *Store) CreateRestoreTest(ctx context.Context, test *RestoreTest) error {
	if test.BackupSource == "" {
		return errors.New("store: restore test backup source is required")
	}
	if test.ID == "" {
		test.ID = newID()
	}
	if test.StartedAt.IsZero() {
		test.StartedAt = s.now()
	}
	if test.Status == "" {
		test.Status = StatusRunning
	}
	_, err := s.db.ExecContext(ctx, `
insert into restore_tests (id, started_at, finished_at, backup_source, status, threads_count, users_count, workspaces_count, memories_count, error)
values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		test.ID, formatTime(test.StartedAt), nullTime(test.FinishedAt), test.BackupSource, test.Status,
		nullInt(test.ThreadsCount), nullInt(test.UsersCount), nullInt(test.WorkspacesCount), nullInt(test.MemoriesCount), nullString(test.Error))
	if err != nil {
		return fmt.Errorf("store: create restore test: %w", err)
	}
	return nil
}

// UpdateRestoreTest overwrites every mutable field of the test with test.ID.
func (s *Store) UpdateRestoreTest(ctx context.Context, test RestoreTest) error {
	res, err := s.db.ExecContext(ctx, `
update restore_tests set finished_at = ?, status = ?, threads_count = ?, users_count = ?, workspaces_count = ?, memories_count = ?, error = ?
where id = ?`,
		nullTime(test.FinishedAt), test.Status, nullInt(test.ThreadsCount), nullInt(test.UsersCount),
		nullInt(test.WorkspacesCount), nullInt(test.MemoriesCount), nullString(test.Error), test.ID)
	if err != nil {
		return fmt.Errorf("store: update restore test: %w", err)
	}
	return requireOneRow(res)
}

const restoreColumns = `id, started_at, finished_at, backup_source, status, threads_count, users_count, workspaces_count, memories_count, error`

// ListRestoreTests returns the newest tests first.
func (s *Store) ListRestoreTests(ctx context.Context, limit int) ([]RestoreTest, error) {
	rows, err := s.db.QueryContext(ctx,
		"select "+restoreColumns+" from restore_tests order by started_at desc, id desc limit ?", clampLimit(limit))
	if err != nil {
		return nil, fmt.Errorf("store: list restore tests: %w", err)
	}
	defer rows.Close()
	tests := []RestoreTest{}
	for rows.Next() {
		test, err := scanRestoreTest(rows)
		if err != nil {
			return nil, err
		}
		tests = append(tests, test)
	}
	return tests, rows.Err()
}

// LatestSuccessfulRestoreTest returns the newest test with status "ok", or
// ErrNotFound.
func (s *Store) LatestSuccessfulRestoreTest(ctx context.Context) (RestoreTest, error) {
	return scanRestoreTest(s.db.QueryRowContext(ctx,
		"select "+restoreColumns+" from restore_tests where status = ? order by started_at desc, id desc limit 1", StatusOK))
}

func scanRestoreTest(row scanner) (RestoreTest, error) {
	var (
		test                       RestoreTest
		startedAt                  string
		finishedAt, errText        sql.NullString
		threads, users, workspaces sql.NullInt64
		memories                   sql.NullInt64
	)
	err := row.Scan(&test.ID, &startedAt, &finishedAt, &test.BackupSource, &test.Status, &threads, &users, &workspaces, &memories, &errText)
	if errors.Is(err, sql.ErrNoRows) {
		return test, ErrNotFound
	}
	if err != nil {
		return test, fmt.Errorf("store: scan restore test: %w", err)
	}
	if test.StartedAt, err = parseTime(startedAt); err != nil {
		return test, err
	}
	if test.FinishedAt, err = parseNullTime(finishedAt); err != nil {
		return test, err
	}
	test.ThreadsCount, test.UsersCount, test.WorkspacesCount = intPtr(threads), intPtr(users), intPtr(workspaces)
	test.MemoriesCount = intPtr(memories)
	test.Error = errText.String
	return test, nil
}
