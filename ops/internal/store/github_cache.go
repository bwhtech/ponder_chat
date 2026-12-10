package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// SaveGitHubReleases stores the latest synced GitHub Releases JSON payload and
// timestamp in ops.db so ponder-ops can serve previously synced releases across
// restarts when GitHub is rate-limited or unreachable.
func (s *Store) SaveGitHubReleases(ctx context.Context, rawJSON []byte, syncedAt time.Time) error {
	if len(rawJSON) == 0 {
		return errors.New("store: empty github releases payload")
	}
	if syncedAt.IsZero() {
		syncedAt = s.now()
	}
	_, err := s.db.ExecContext(ctx, `
		insert into github_release_cache (id, releases_json, synced_at)
		values (1, ?, ?)
		on conflict(id) do update set
			releases_json = excluded.releases_json,
			synced_at = excluded.synced_at
	`, string(rawJSON), formatTime(syncedAt))
	if err != nil {
		return fmt.Errorf("store: save github release cache: %w", err)
	}
	return nil
}

// LoadGitHubReleases returns the last saved GitHub Releases JSON payload and
// when it was synced, or ErrNotFound if no sync has been saved yet.
func (s *Store) LoadGitHubReleases(ctx context.Context) ([]byte, time.Time, error) {
	var (
		raw    string
		synced string
	)
	err := s.db.QueryRowContext(ctx, `select releases_json, synced_at from github_release_cache where id = 1`).Scan(&raw, &synced)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, time.Time{}, ErrNotFound
	}
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("store: load github release cache: %w", err)
	}
	t, err := parseTime(synced)
	if err != nil {
		return nil, time.Time{}, err
	}
	return []byte(raw), t, nil
}
