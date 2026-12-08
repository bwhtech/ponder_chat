package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Deploy targets.
const (
	TargetPonderChat = "ponder-chat"
	TargetPonderOps  = "ponder-ops"
)

// Deploy step statuses.
const (
	StepPending = "pending"
	StepRunning = "running"
	StepOK      = "ok"
	StepFailed  = "failed"
	StepSkipped = "skipped"
)

// DeployRun is one release install, rollback or self-update.
type DeployRun struct {
	ID          string       `json:"id"`
	StartedAt   time.Time    `json:"startedAt"`
	FinishedAt  *time.Time   `json:"finishedAt,omitempty"`
	Actor       string       `json:"actor"`
	Target      string       `json:"target"`
	FromVersion string       `json:"fromVersion,omitempty"`
	ToVersion   string       `json:"toVersion"`
	Status      string       `json:"status"`
	PreBackupID string       `json:"preBackupId,omitempty"`
	Steps       []DeployStep `json:"steps"`
	Error       string       `json:"error,omitempty"`
}

// DeployStep is one step of a deploy, stored in deploy_runs.steps_json.
type DeployStep struct {
	Name       string     `json:"name"`
	Status     string     `json:"status"`
	Message    string     `json:"message,omitempty"`
	StartedAt  *time.Time `json:"startedAt,omitempty"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
}

// TryStartDeployRun inserts run as "running" unless a deploy of any target
// is already running, in which case it returns ErrDeployInProgress: a
// ponder-ops self-update and a Ponder Chat deploy or rollback never overlap.
// The check and insert happen in one immediate transaction, and a partial
// unique index backs it up. Empty ID and StartedAt are filled in.
func (s *Store) TryStartDeployRun(ctx context.Context, run *DeployRun) error {
	if run.Actor == "" || run.Target == "" || run.ToVersion == "" {
		return errors.New("store: deploy run needs actor, target and toVersion")
	}
	if run.ID == "" {
		run.ID = newID()
	}
	if run.StartedAt.IsZero() {
		run.StartedAt = s.now()
	}
	run.Status = StatusRunning
	steps, err := encodeSteps(run.Steps)
	if err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin deploy: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var running int
	if err := tx.QueryRowContext(ctx,
		"select count(*) from deploy_runs where status = ?", StatusRunning,
	).Scan(&running); err != nil {
		return fmt.Errorf("store: check running deploys: %w", err)
	}
	if running > 0 {
		return ErrDeployInProgress
	}
	_, err = tx.ExecContext(ctx, `
insert into deploy_runs (id, started_at, finished_at, actor, target, from_version, to_version, status, pre_backup_id, steps_json, error)
values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		run.ID, formatTime(run.StartedAt), nullTime(run.FinishedAt), run.Actor, run.Target,
		nullString(run.FromVersion), run.ToVersion, run.Status, nullString(run.PreBackupID), steps, nullString(run.Error))
	if isUniqueViolation(err) {
		return ErrDeployInProgress
	}
	if err != nil {
		return fmt.Errorf("store: insert deploy run: %w", err)
	}
	if err := tx.Commit(); err != nil {
		if isUniqueViolation(err) {
			return ErrDeployInProgress
		}
		return fmt.Errorf("store: commit deploy run: %w", err)
	}
	return nil
}

// UpdateDeployRun overwrites every mutable field of the run with run.ID.
func (s *Store) UpdateDeployRun(ctx context.Context, run DeployRun) error {
	steps, err := encodeSteps(run.Steps)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `
update deploy_runs set finished_at = ?, from_version = ?, to_version = ?, status = ?, pre_backup_id = ?, steps_json = ?, error = ?
where id = ?`,
		nullTime(run.FinishedAt), nullString(run.FromVersion), run.ToVersion, run.Status,
		nullString(run.PreBackupID), steps, nullString(run.Error), run.ID)
	if isUniqueViolation(err) {
		return ErrDeployInProgress
	}
	if err != nil {
		return fmt.Errorf("store: update deploy run: %w", err)
	}
	return requireOneRow(res)
}

const deployColumns = `id, started_at, finished_at, actor, target, from_version, to_version, status, pre_backup_id, steps_json, error`

// GetDeployRun returns the run with id, or ErrNotFound.
func (s *Store) GetDeployRun(ctx context.Context, id string) (DeployRun, error) {
	return scanDeployRun(s.db.QueryRowContext(ctx, "select "+deployColumns+" from deploy_runs where id = ?", id))
}

// ListDeployRuns returns the newest runs first.
func (s *Store) ListDeployRuns(ctx context.Context, limit int) ([]DeployRun, error) {
	rows, err := s.db.QueryContext(ctx,
		"select "+deployColumns+" from deploy_runs order by started_at desc, id desc limit ?", clampLimit(limit))
	if err != nil {
		return nil, fmt.Errorf("store: list deploy runs: %w", err)
	}
	defer rows.Close()
	runs := []DeployRun{}
	for rows.Next() {
		run, err := scanDeployRun(rows)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

func scanDeployRun(row scanner) (DeployRun, error) {
	var (
		run                                         DeployRun
		startedAt, steps                            string
		finishedAt, fromVersion, preBackup, errText sql.NullString
	)
	err := row.Scan(&run.ID, &startedAt, &finishedAt, &run.Actor, &run.Target, &fromVersion, &run.ToVersion,
		&run.Status, &preBackup, &steps, &errText)
	if errors.Is(err, sql.ErrNoRows) {
		return run, ErrNotFound
	}
	if err != nil {
		return run, fmt.Errorf("store: scan deploy run: %w", err)
	}
	if run.StartedAt, err = parseTime(startedAt); err != nil {
		return run, err
	}
	if run.FinishedAt, err = parseNullTime(finishedAt); err != nil {
		return run, err
	}
	if err := json.Unmarshal([]byte(steps), &run.Steps); err != nil {
		return run, fmt.Errorf("store: decode steps_json: %w", err)
	}
	run.FromVersion, run.PreBackupID, run.Error = fromVersion.String, preBackup.String, errText.String
	return run, nil
}

func encodeSteps(steps []DeployStep) (string, error) {
	if steps == nil {
		steps = []DeployStep{}
	}
	b, err := json.Marshal(steps)
	if err != nil {
		return "", fmt.Errorf("store: encode steps: %w", err)
	}
	return string(b), nil
}
