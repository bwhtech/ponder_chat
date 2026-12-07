package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Sentinel check statuses.
const (
	CheckOK      = "ok"
	CheckFailing = "failing"
)

// Sentinel event types.
const (
	EventAlert        = "alert"
	EventRepeat       = "repeat"
	EventResolved     = "resolved"
	EventDailySummary = "daily_summary"
)

// SentinelCheck is the latest state of one health check.
type SentinelCheck struct {
	CheckKey      string     `json:"checkKey"`
	Status        string     `json:"status"`
	Message       string     `json:"message"`
	CheckedAt     time.Time  `json:"checkedAt"`
	FailingSince  *time.Time `json:"failingSince,omitempty"`
	LastAlertedAt *time.Time `json:"lastAlertedAt,omitempty"`
}

// SentinelEvent is one alert, repeat, resolution or summary.
type SentinelEvent struct {
	ID        int64     `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	CheckKey  string    `json:"checkKey"`
	EventType string    `json:"eventType"`
	Message   string    `json:"message"`
}

const checkColumns = `check_key, status, message, checked_at, failing_since, last_alerted_at`

// GetSentinelCheck returns the check with key, or ErrNotFound.
func (s *Store) GetSentinelCheck(ctx context.Context, key string) (SentinelCheck, error) {
	return scanSentinelCheck(s.db.QueryRowContext(ctx, "select "+checkColumns+" from sentinel_checks where check_key = ?", key))
}

// UpsertSentinelCheck inserts or replaces the check with check.CheckKey.
// A zero CheckedAt is set to now.
func (s *Store) UpsertSentinelCheck(ctx context.Context, check SentinelCheck) error {
	if check.CheckKey == "" || check.Status == "" {
		return errors.New("store: sentinel check needs checkKey and status")
	}
	if check.CheckedAt.IsZero() {
		check.CheckedAt = s.now()
	}
	_, err := s.db.ExecContext(ctx, `
insert into sentinel_checks (check_key, status, message, checked_at, failing_since, last_alerted_at)
values (?, ?, ?, ?, ?, ?)
on conflict (check_key) do update set
	status = excluded.status,
	message = excluded.message,
	checked_at = excluded.checked_at,
	failing_since = excluded.failing_since,
	last_alerted_at = excluded.last_alerted_at`,
		check.CheckKey, check.Status, check.Message, formatTime(check.CheckedAt),
		nullTime(check.FailingSince), nullTime(check.LastAlertedAt))
	if err != nil {
		return fmt.Errorf("store: upsert sentinel check: %w", err)
	}
	return nil
}

// ListSentinelChecks returns every check ordered by key.
func (s *Store) ListSentinelChecks(ctx context.Context) ([]SentinelCheck, error) {
	rows, err := s.db.QueryContext(ctx, "select "+checkColumns+" from sentinel_checks order by check_key")
	if err != nil {
		return nil, fmt.Errorf("store: list sentinel checks: %w", err)
	}
	defer rows.Close()
	checks := []SentinelCheck{}
	for rows.Next() {
		check, err := scanSentinelCheck(rows)
		if err != nil {
			return nil, err
		}
		checks = append(checks, check)
	}
	return checks, rows.Err()
}

func scanSentinelCheck(row scanner) (SentinelCheck, error) {
	var (
		check                       SentinelCheck
		checkedAt                   string
		failingSince, lastAlertedAt sql.NullString
	)
	err := row.Scan(&check.CheckKey, &check.Status, &check.Message, &checkedAt, &failingSince, &lastAlertedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return check, ErrNotFound
	}
	if err != nil {
		return check, fmt.Errorf("store: scan sentinel check: %w", err)
	}
	if check.CheckedAt, err = parseTime(checkedAt); err != nil {
		return check, err
	}
	if check.FailingSince, err = parseNullTime(failingSince); err != nil {
		return check, err
	}
	if check.LastAlertedAt, err = parseNullTime(lastAlertedAt); err != nil {
		return check, err
	}
	return check, nil
}

// RecordSentinelEvent inserts event and writes its new ID (and CreatedAt,
// when zero) back.
func (s *Store) RecordSentinelEvent(ctx context.Context, event *SentinelEvent) error {
	if event.CheckKey == "" || event.EventType == "" {
		return errors.New("store: sentinel event needs checkKey and eventType")
	}
	if event.CreatedAt.IsZero() {
		event.CreatedAt = s.now()
	}
	res, err := s.db.ExecContext(ctx,
		"insert into sentinel_events (created_at, check_key, event_type, message) values (?, ?, ?, ?)",
		formatTime(event.CreatedAt), event.CheckKey, event.EventType, event.Message)
	if err != nil {
		return fmt.Errorf("store: record sentinel event: %w", err)
	}
	if event.ID, err = res.LastInsertId(); err != nil {
		return fmt.Errorf("store: sentinel event id: %w", err)
	}
	return nil
}

// ListSentinelEvents returns the newest events first.
func (s *Store) ListSentinelEvents(ctx context.Context, limit int) ([]SentinelEvent, error) {
	rows, err := s.db.QueryContext(ctx,
		"select id, created_at, check_key, event_type, message from sentinel_events order by created_at desc, id desc limit ?",
		clampLimit(limit))
	if err != nil {
		return nil, fmt.Errorf("store: list sentinel events: %w", err)
	}
	defer rows.Close()
	events := []SentinelEvent{}
	for rows.Next() {
		var (
			event     SentinelEvent
			createdAt string
		)
		if err := rows.Scan(&event.ID, &createdAt, &event.CheckKey, &event.EventType, &event.Message); err != nil {
			return nil, fmt.Errorf("store: scan sentinel event: %w", err)
		}
		if event.CreatedAt, err = parseTime(createdAt); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, rows.Err()
}
