// Package sentinel is ponder-ops's watchman. It replaces deploy/sentinel.sh:
// every interval it checks the server and the app, sends a high-priority ntfy
// alert when a check starts failing, again every repeat_alert_hours while it
// stays failing, and a low-priority one when it is fixed. Once a day it sends
// a summary. The state of each check is kept in ops.db (sentinel_checks), and
// every alert in sentinel_events.
package sentinel

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
)

// Store is the part of *store.Store the sentinel uses.
type Store interface {
	GetSentinelCheck(ctx context.Context, key string) (store.SentinelCheck, error)
	UpsertSentinelCheck(ctx context.Context, check store.SentinelCheck) error
	RecordSentinelEvent(ctx context.Context, event *store.SentinelEvent) error
	ListBackupRuns(ctx context.Context, limit int) ([]store.BackupRun, error)
	LatestSuccessfulRestoreTest(ctx context.Context) (store.RestoreTest, error)
}

// Options build a Sentinel.
type Options struct {
	Config *config.Config
	Store  Store
	// DB is Ponder Chat's read-only Postgres; nil skips the database checks.
	DB     sysinfo.DB
	Probes Probes
	// Notifier defaults to ntfy at sentinel.notify_url.
	Notifier Notifier
	// Now defaults to time.Now.
	Now    func() time.Time
	Logger *slog.Logger
}

// Sentinel runs the checks and sends the alerts.
type Sentinel struct {
	cfg      *config.Config
	store    Store
	db       sysinfo.DB
	probes   Probes
	notifier Notifier
	now      func() time.Time
	log      *slog.Logger
	name     string

	// mu makes check runs and reports apply one at a time.
	mu sync.Mutex

	// Scheduler timings; tests shorten them.
	interval     time.Duration
	initialDelay time.Duration
	confirmDelay time.Duration
}

// New makes a Sentinel. Config, Store and Probes are required.
func New(opts Options) (*Sentinel, error) {
	if opts.Config == nil || opts.Store == nil || opts.Probes == nil {
		return nil, errors.New("sentinel: Config, Store and Probes are required")
	}
	s := &Sentinel{
		cfg:      opts.Config,
		store:    opts.Store,
		db:       opts.DB,
		probes:   opts.Probes,
		notifier: opts.Notifier,
		now:      opts.Now,
		log:      opts.Logger,
		name:     opts.Config.Instance.ID,
	}
	if s.notifier == nil {
		s.notifier = &Ntfy{URL: opts.Config.Sentinel.NotifyURL}
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.log == nil {
		s.log = slog.Default()
	}
	if s.name == "" {
		s.name, _ = os.Hostname()
	}
	s.interval = time.Duration(opts.Config.Sentinel.IntervalSeconds) * time.Second
	if s.interval <= 0 {
		s.interval = 5 * time.Minute
	}
	s.initialDelay = 30 * time.Second
	s.confirmDelay = time.Minute
	return s, nil
}

func (s *Sentinel) repeatAfter() time.Duration {
	h := s.cfg.Sentinel.RepeatAlertHours
	if h <= 0 {
		h = 6
	}
	return time.Duration(h) * time.Hour
}

// RunChecks runs every check and applies the alert state machine to each.
// A new failure that may pass by itself is confirmed first (confirm.go).
// Skipped checks keep their stored state. It returns every result, skipped
// ones included.
func (s *Sentinel) RunChecks(ctx context.Context) ([]Result, error) {
	var (
		results []Result
		errs    []error
	)
	unconfirmed := map[int]check{}
	for _, c := range s.checks() {
		if ctx.Err() != nil {
			return results, ctx.Err()
		}
		res := c.run(ctx)
		results = append(results, res)
		if s.needsConfirming(ctx, res) {
			s.log.Warn("sentinel: check failed, checking again", "check", res.Key, "message", res.Message)
			unconfirmed[len(results)-1] = c
			continue
		}
		errs = append(errs, s.settle(ctx, res))
	}
	retried := slices.Sorted(maps.Keys(unconfirmed))
	if err := s.confirm(ctx, unconfirmed, results); err != nil {
		return results, errors.Join(append(errs, err)...)
	}
	for _, i := range retried {
		errs = append(errs, s.settle(ctx, results[i]))
	}
	return results, errors.Join(errs...)
}

// settle applies one result, or logs why the check was skipped.
func (s *Sentinel) settle(ctx context.Context, res Result) error {
	if res.Status != StatusSkipped {
		return s.apply(ctx, res, false)
	}
	if res.Message != "" {
		s.log.Warn("sentinel: check skipped", "check", res.Key, "reason", res.Message)
	}
	return nil
}

// ReportImmediateFailure marks checkKey failing and alerts now, even when it
// was already failing and alerted lately. internal/backup calls it with
// CheckBackupRun when a backup run fails.
func (s *Sentinel) ReportImmediateFailure(ctx context.Context, checkKey, message string) error {
	return s.apply(ctx, Result{Key: checkKey, Status: store.CheckFailing, Message: message}, true)
}

// ReportRecovery marks checkKey ok, with a resolution alert when it was
// failing.
func (s *Sentinel) ReportRecovery(ctx context.Context, checkKey string) error {
	return s.apply(ctx, ok(checkKey), false)
}

func (s *Sentinel) alertTitle(key string) string {
	return fmt.Sprintf("Ponder Chat: %s (%s)", key, s.name)
}

// apply moves one check through ok -> failing (alert) -> failing (repeat
// every repeatAfter) -> ok (resolved). force alerts even inside the repeat
// window. When a notification fails, last_alerted_at is not moved, so the
// next run tries again.
func (s *Sentinel) apply(ctx context.Context, res Result, force bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	prev, err := s.store.GetSentinelCheck(ctx, res.Key)
	found := err == nil
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	wasFailing := found && prev.Status == store.CheckFailing

	next := store.SentinelCheck{CheckKey: res.Key, Status: res.Status, Message: res.Message, CheckedAt: now}

	if res.Status == store.CheckOK {
		if wasFailing {
			title := fmt.Sprintf("Ponder Chat: %s resolved (%s)", res.Key, s.name)
			s.send(ctx, title, "Back to normal.", PriorityLow)
			if err := s.record(ctx, res.Key, store.EventResolved, "Back to normal."); err != nil {
				return err
			}
		}
		return s.store.UpsertSentinelCheck(ctx, next)
	}

	next.FailingSince = &now
	if wasFailing {
		next.FailingSince = prev.FailingSince
		next.LastAlertedAt = prev.LastAlertedAt
		if next.FailingSince == nil {
			next.FailingSince = &now
		}
	}
	due := force || next.LastAlertedAt == nil || now.Sub(*next.LastAlertedAt) >= s.repeatAfter()
	if due {
		event := store.EventAlert
		if wasFailing && prev.LastAlertedAt != nil {
			event = store.EventRepeat
		}
		// A failed notification is retried on the next run, so it is
		// recorded once it goes through, not every few minutes.
		if s.send(ctx, s.alertTitle(res.Key), res.Message, PriorityHigh) {
			next.LastAlertedAt = &now
			if err := s.record(ctx, res.Key, event, res.Message); err != nil {
				return err
			}
		}
	}
	return s.store.UpsertSentinelCheck(ctx, next)
}

// send notifies and logs. It reports whether the alert was delivered, or
// went to the log only because no notify_url is set.
func (s *Sentinel) send(ctx context.Context, title, message, priority string) bool {
	s.log.Info("sentinel: "+title, "message", message, "priority", priority)
	err := s.notifier.Notify(ctx, title, message, priority)
	switch {
	case err == nil, errors.Is(err, ErrNotifyNotConfigured):
		return true
	default:
		s.log.Error("sentinel: notify failed", "title", title, "error", err)
		return false
	}
}

func (s *Sentinel) record(ctx context.Context, key, eventType, message string) error {
	return s.store.RecordSentinelEvent(ctx, &store.SentinelEvent{
		CreatedAt: s.now().UTC(),
		CheckKey:  key,
		EventType: eventType,
		Message:   message,
	})
}

// EventTest is the sentinel_events type of a test alert.
const EventTest = "test"

// TestAlertResult is POST /api/sentinel/test-alert's answer.
type TestAlertResult struct {
	OK       bool   `json:"ok"`
	Notified bool   `json:"notified"`
	Message  string `json:"message"`
}

// SendTestAlert sends a test notification on behalf of actor and records it.
// Without notify_url it records the event and says nothing was sent.
func (s *Sentinel) SendTestAlert(ctx context.Context, actor string) (TestAlertResult, error) {
	if actor == "" {
		actor = "someone"
	}
	title := fmt.Sprintf("Ponder Chat: test alert (%s)", s.name)
	body := fmt.Sprintf("Test alert sent by %s from ponder-ops. Alerts reach you.", actor)
	err := s.notifier.Notify(ctx, title, body, PriorityDefault)

	var res TestAlertResult
	switch {
	case err == nil:
		res = TestAlertResult{OK: true, Notified: true, Message: "Test alert sent."}
	case errors.Is(err, ErrNotifyNotConfigured):
		res = TestAlertResult{OK: true, Message: "No sentinel.notify_url is set: alerts go to the ponder-ops log only."}
	default:
		res = TestAlertResult{Message: "The test alert could not be sent: " + err.Error()}
	}
	if err := s.record(ctx, "test-alert", EventTest, fmt.Sprintf("%s by %s: %s", title, actor, res.Message)); err != nil {
		return res, err
	}
	return res, nil
}
