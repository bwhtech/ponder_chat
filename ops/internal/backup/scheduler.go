package backup

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// StartScheduler runs the daily backup at backup.schedule (UTC HH:MM) until
// ctx ends. On backup.restore_test_weekday, a restore test follows a
// successful scheduled backup.
func (m *Manager) StartScheduler(ctx context.Context) error {
	if _, err := nextRun(m.opts.Now(), m.opts.Backup.Schedule); err != nil {
		return err
	}
	go func() {
		for {
			next, _ := nextRun(m.opts.Now(), m.opts.Backup.Schedule)
			timer := time.NewTimer(time.Until(next))
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
				m.runScheduled(ctx)
			}
		}
	}()
	return nil
}

// runScheduled makes the scheduled backup and, on the restore-test
// weekday, tests the dump it just made: the plain local dump, or with
// backup.encrypt_local the plain copy kept for this test before it is removed.
func (m *Manager) runScheduled(ctx context.Context) {
	if !strings.EqualFold(m.opts.Now().UTC().Weekday().String(), m.opts.Backup.RestoreTestWeekday) {
		_, _ = m.Run(ctx, store.TriggerScheduled, "")
		return
	}
	run, plain, err := m.runKeepingPlain(ctx, store.TriggerScheduled)
	if plain != "" {
		defer func() { _ = os.Remove(plain) }()
	}
	if err != nil || run == nil {
		return
	}
	if plain != "" {
		_, _ = m.restoreTestFile(ctx, plain, filepath.Base(run.LocalPath))
		return
	}
	source := ""
	if !strings.HasSuffix(run.LocalPath, ".age") {
		source = filepath.Base(run.LocalPath)
	}
	_, _ = m.RunRestoreTest(ctx, source)
}

// nextRun returns the first HH:MM UTC strictly after now.
func nextRun(now time.Time, schedule string) (time.Time, error) {
	clock, err := time.Parse("15:04", schedule)
	if err != nil {
		return time.Time{}, fmt.Errorf("backup: backup.schedule must be HH:MM (UTC): %w", err)
	}
	now = now.UTC()
	next := time.Date(now.Year(), now.Month(), now.Day(), clock.Hour(), clock.Minute(), 0, 0, time.UTC)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return next, nil
}
