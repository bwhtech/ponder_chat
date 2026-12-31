package sentinel

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo/sysinfotest"
)

// --- fakes ---

type fakeProbes struct {
	mu          sync.Mutex
	inactive    map[string]bool
	healthFail  map[string]bool // URL -> fails
	healthErr   error           // what a failing URL returns; default: connection refused
	healthFails int             // when set, how many probes fail before they pass
	caddyErr    error
	healthURLs  []string
	status      sysinfo.PonderStatus
	statusErr   error
	disk        sysinfo.DiskUsage
	diskErr     error
	mem         sysinfo.Memory
	degraded    int
	degradedErr error
	github      GitHubTokenResult
	githubErr   error
	githubCalls int
}

func healthyProbes() *fakeProbes {
	return &fakeProbes{
		inactive:   map[string]bool{},
		healthFail: map[string]bool{},
		status:     sysinfo.PonderStatus{Reachable: true, DBOk: true, WebBuildPresent: true, WorkerLockHeld: true},
		disk:       sysinfo.DiskUsage{TotalBytes: 100, UsedBytes: 40, FreeBytes: 60},
		mem:        sysinfo.Memory{TotalBytes: 100, AvailableBytes: 50},
		github:     GitHubTokenResult{StatusCode: 200},
	}
}

func (p *fakeProbes) ServiceActive(_ context.Context, unit string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return !p.inactive[unit]
}

func (p *fakeProbes) HTTPHealth(_ context.Context, url string, _ time.Duration) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.healthURLs = append(p.healthURLs, url)
	if !p.healthFail[url] {
		return nil
	}
	if p.healthFails > 0 {
		p.healthFails--
		p.healthFail[url] = p.healthFails > 0
	}
	if p.healthErr != nil {
		return p.healthErr
	}
	return errors.New("connection refused")
}

func (p *fakeProbes) CaddyHealth(context.Context, string, time.Duration) error { return p.caddyErr }

func (p *fakeProbes) PonderStatus(context.Context) (sysinfo.PonderStatus, error) {
	return p.status, p.statusErr
}
func (p *fakeProbes) Disk() (sysinfo.DiskUsage, error) { return p.disk, p.diskErr }
func (p *fakeProbes) Memory() (sysinfo.Memory, error)  { return p.mem, nil }
func (p *fakeProbes) DegradedReplies(context.Context, time.Duration) (int, error) {
	return p.degraded, p.degradedErr
}
func (p *fakeProbes) GitHubToken(context.Context) (GitHubTokenResult, error) {
	p.githubCalls++
	return p.github, p.githubErr
}

type sent struct{ title, message, priority string }

type fakeNotifier struct {
	mu   sync.Mutex
	sent []sent
	err  error
}

func (n *fakeNotifier) Notify(_ context.Context, title, message, priority string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.err != nil {
		return n.err
	}
	n.sent = append(n.sent, sent{title, message, priority})
	return nil
}

func (n *fakeNotifier) take() []sent {
	n.mu.Lock()
	defer n.mu.Unlock()
	s := n.sent
	n.sent = nil
	return s
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

var t0 = time.Date(2026, 12, 7, 3, 30, 0, 0, time.UTC)

type harness struct {
	s      *Sentinel
	store  *store.Store
	probes *fakeProbes
	notify *fakeNotifier
	clock  *clock
	db     *sysinfotest.FakeDB
	cfg    *config.Config
}

func newHarness(t *testing.T, mutate ...func(*config.Config)) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cfg := config.DefaultConfig()
	cfg.Instance.ID = "acme"
	cfg.Instance.Domain = "chat.acme.org"
	for _, m := range mutate {
		m(&cfg)
	}
	h := &harness{
		store:  st,
		probes: healthyProbes(),
		notify: &fakeNotifier{},
		clock:  &clock{t: t0},
		db:     healthyDB(),
		cfg:    &cfg,
	}
	h.s, err = New(Options{
		Config: &cfg, Store: st, DB: h.db, Probes: h.probes, Notifier: h.notify,
		Now: h.clock.now, Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	h.s.confirmDelay = 0
	// A recent good backup and restore test, so only what a test breaks fails.
	h.addBackup(t, t0.Add(-time.Hour), store.StatusOK, nil)
	h.addRestoreTest(t, t0.Add(-24*time.Hour))
	return h
}

func healthyDB() *sysinfotest.FakeDB {
	return (&sysinfotest.FakeDB{}).
		On("workflow.workflow_runs where status = 'failed'", int64(0)).
		On("from thread_runs where finished_at is null", int64(0)).
		On("graphile_worker._private_jobs", int64(0)).
		On("::float8 from runs", 1.234)
}

func (h *harness) setDB(db *sysinfotest.FakeDB) {
	h.db = db
	h.s.db = db
}

func (h *harness) addBackup(t *testing.T, at time.Time, status string, s3Keys []string) {
	t.Helper()
	run := &store.BackupRun{StartedAt: at, Trigger: store.TriggerScheduled, Status: status, S3Keys: s3Keys}
	if err := h.store.CreateBackupRun(context.Background(), run); err != nil {
		t.Fatal(err)
	}
	finished := at.Add(time.Minute)
	run.FinishedAt = &finished
	if err := h.store.UpdateBackupRun(context.Background(), *run); err != nil {
		t.Fatal(err)
	}
}

func (h *harness) addRestoreTest(t *testing.T, at time.Time) {
	t.Helper()
	test := &store.RestoreTest{StartedAt: at, BackupSource: "local", Status: store.StatusOK}
	if err := h.store.CreateRestoreTest(context.Background(), test); err != nil {
		t.Fatal(err)
	}
}

func (h *harness) run(t *testing.T) map[string]Result {
	t.Helper()
	results, err := h.s.RunChecks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]Result{}
	for _, r := range results {
		byKey[r.Key] = r
	}
	return byKey
}

func (h *harness) check(t *testing.T, key string) store.SentinelCheck {
	t.Helper()
	c, err := h.store.GetSentinelCheck(context.Background(), key)
	if err != nil {
		t.Fatalf("check %s: %v", key, err)
	}
	return c
}

func (h *harness) events(t *testing.T) []store.SentinelEvent {
	t.Helper()
	ev, err := h.store.ListSentinelEvents(context.Background(), 100)
	if err != nil {
		t.Fatal(err)
	}
	return ev
}

// --- the alert state machine ---

func TestAllHealthySendsNothing(t *testing.T) {
	h := newHarness(t)
	results := h.run(t)
	for _, key := range []string{
		"service-ponder-chat", "service-caddy", "service-postgresql", CheckHealth, CheckPublic,
		CheckDisk, CheckMemory, CheckBackup, CheckRestoreTest, CheckFailedReplies, CheckStuckReplies,
		CheckDegradedReplies, CheckQueueErrors, CheckSpend,
	} {
		r, ok := results[key]
		if !ok || r.Status != store.CheckOK {
			t.Errorf("%s = %+v", key, r)
		}
	}
	if r := results[CheckGitHubToken]; r.Status != StatusSkipped {
		t.Errorf("github-token without a token = %+v, want skipped", r)
	}
	if got := h.notify.take(); len(got) != 0 {
		t.Errorf("sent %+v", got)
	}
	if got := h.events(t); len(got) != 0 {
		t.Errorf("events %+v", got)
	}
}

func TestAlertSuppressRepeatResolve(t *testing.T) {
	h := newHarness(t)
	h.run(t)

	// ok -> failing: one high alert.
	h.probes.inactive["caddy"] = true
	h.clock.advance(5 * time.Minute)
	failedAt := h.clock.now()
	h.run(t)
	got := h.notify.take()
	if len(got) != 1 || got[0].title != "Ponder Chat: service-caddy (acme)" || got[0].priority != PriorityHigh ||
		got[0].message != "caddy is not running. sudo journalctl -u caddy -n 50" {
		t.Fatalf("first alert = %+v", got)
	}
	c := h.check(t, "service-caddy")
	if c.Status != store.CheckFailing || !c.FailingSince.Equal(failedAt) || !c.LastAlertedAt.Equal(failedAt) {
		t.Errorf("after alert: %+v", c)
	}

	// Still failing within 6h: nothing sent, failing_since kept.
	for range 5 {
		h.clock.advance(time.Hour)
		h.run(t)
	}
	if got := h.notify.take(); len(got) != 0 {
		t.Errorf("sent inside the repeat window: %+v", got)
	}
	c = h.check(t, "service-caddy")
	if !c.FailingSince.Equal(failedAt) || !c.LastAlertedAt.Equal(failedAt) || !c.CheckedAt.Equal(h.clock.now()) {
		t.Errorf("while suppressed: %+v", c)
	}

	// 6h after the alert: a high repeat.
	h.clock.advance(time.Hour)
	repeatAt := h.clock.now()
	h.run(t)
	got = h.notify.take()
	if len(got) != 1 || got[0].priority != PriorityHigh || got[0].title != "Ponder Chat: service-caddy (acme)" {
		t.Fatalf("repeat = %+v", got)
	}
	c = h.check(t, "service-caddy")
	if !c.FailingSince.Equal(failedAt) || !c.LastAlertedAt.Equal(repeatAt) {
		t.Errorf("after repeat: %+v", c)
	}

	// Fixed: a low resolution, state cleared.
	h.probes.inactive["caddy"] = false
	h.clock.advance(5 * time.Minute)
	h.run(t)
	got = h.notify.take()
	if len(got) != 1 || got[0].title != "Ponder Chat: service-caddy resolved (acme)" ||
		got[0].message != "Back to normal." || got[0].priority != PriorityLow {
		t.Fatalf("resolution = %+v", got)
	}
	c = h.check(t, "service-caddy")
	if c.Status != store.CheckOK || c.FailingSince != nil || c.LastAlertedAt != nil || c.Message != "" {
		t.Errorf("after resolve: %+v", c)
	}
	// Staying fixed sends nothing more.
	h.clock.advance(5 * time.Minute)
	h.run(t)
	if got := h.notify.take(); len(got) != 0 {
		t.Errorf("sent after resolve: %+v", got)
	}

	events := h.events(t)
	var types []string
	for i := len(events) - 1; i >= 0; i-- {
		types = append(types, events[i].CheckKey+":"+events[i].EventType)
	}
	want := "service-caddy:alert service-caddy:repeat service-caddy:resolved"
	if strings.Join(types, " ") != want {
		t.Errorf("events = %v, want %s", types, want)
	}
}

func TestRepeatHoursFromConfig(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Sentinel.RepeatAlertHours = 1 })
	h.probes.inactive["postgresql"] = true
	h.run(t)
	h.clock.advance(59 * time.Minute)
	h.run(t)
	h.clock.advance(time.Minute)
	h.run(t)
	if got := h.notify.take(); len(got) != 2 {
		t.Errorf("sent %d alerts, want alert + repeat after 1h: %+v", len(got), got)
	}
}

func TestFailedNotificationIsRetriedNextRun(t *testing.T) {
	h := newHarness(t)
	h.probes.inactive["caddy"] = true
	h.notify.err = errors.New("ntfy down")
	h.run(t)
	c := h.check(t, "service-caddy")
	if c.Status != store.CheckFailing || c.LastAlertedAt != nil || c.FailingSince == nil {
		t.Errorf("after failed notify: %+v", c)
	}
	if ev := h.events(t); len(ev) != 0 {
		t.Errorf("events recorded for an undelivered alert: %+v", ev)
	}
	h.notify.err = nil
	h.clock.advance(5 * time.Minute)
	h.run(t)
	got := h.notify.take()
	if len(got) != 1 {
		t.Fatalf("retry sent %+v", got)
	}
	ev := h.events(t)
	if len(ev) != 1 || ev[0].EventType != store.EventAlert {
		t.Errorf("events = %+v, want one alert", ev)
	}
	if c := h.check(t, "service-caddy"); !c.FailingSince.Equal(t0) {
		t.Errorf("failing_since moved: %+v", c)
	}
}

func TestWithoutNotifyURLAlertsAreRecorded(t *testing.T) {
	h := newHarness(t)
	h.s.notifier = &Ntfy{} // no URL
	h.probes.inactive["caddy"] = true
	h.run(t)
	c := h.check(t, "service-caddy")
	if c.LastAlertedAt == nil {
		t.Error("journal-only alert should count as sent")
	}
	if ev := h.events(t); len(ev) != 1 || ev[0].EventType != store.EventAlert {
		t.Errorf("events = %+v", ev)
	}
}

func TestSkippedCheckKeepsState(t *testing.T) {
	h := newHarness(t)
	h.probes.diskErr = errors.New("statfs failed")
	results := h.run(t)
	if results[CheckDisk].Status != StatusSkipped {
		t.Errorf("disk = %+v", results[CheckDisk])
	}
	if _, err := h.store.GetSentinelCheck(context.Background(), CheckDisk); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("skipped check stored: %v", err)
	}
}

func TestReportImmediateFailureAndRecovery(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	if err := h.s.ReportImmediateFailure(ctx, CheckBackupRun, "pg_dump failed: disk full"); err != nil {
		t.Fatal(err)
	}
	// A second failure inside the repeat window still alerts: each failed run matters.
	h.clock.advance(10 * time.Minute)
	if err := h.s.ReportImmediateFailure(ctx, CheckBackupRun, "upload failed"); err != nil {
		t.Fatal(err)
	}
	got := h.notify.take()
	if len(got) != 2 || got[0].priority != PriorityHigh || got[1].message != "upload failed" || got[0].title != "Ponder Chat: backup-run (acme)" {
		t.Fatalf("sent %+v", got)
	}
	c := h.check(t, CheckBackupRun)
	if !c.FailingSince.Equal(t0) || !c.LastAlertedAt.Equal(t0.Add(10*time.Minute)) || c.Message != "upload failed" {
		t.Errorf("check = %+v", c)
	}
	// RunChecks does not touch backup-run.
	h.run(t)
	if c := h.check(t, CheckBackupRun); c.Status != store.CheckFailing {
		t.Errorf("RunChecks resolved backup-run: %+v", c)
	}
	if err := h.s.ReportRecovery(ctx, CheckBackupRun); err != nil {
		t.Fatal(err)
	}
	if got := h.notify.take(); len(got) != 1 || got[0].priority != PriorityLow {
		t.Errorf("recovery sent %+v", got)
	}
	events := h.events(t)
	if len(events) != 3 || events[0].EventType != store.EventResolved || events[1].EventType != store.EventRepeat || events[2].EventType != store.EventAlert {
		t.Errorf("events = %+v", events)
	}
}

// --- the checks ---

func failMessage(t *testing.T, results map[string]Result, key string) string {
	t.Helper()
	r := results[key]
	if r.Status != store.CheckFailing {
		t.Fatalf("%s = %+v, want failing", key, r)
	}
	return r.Message
}

func TestHealthCheck(t *testing.T) {
	t.Run("health endpoint down", func(t *testing.T) {
		h := newHarness(t)
		h.probes.healthFail["http://127.0.0.1:3500/health"] = true
		if msg := failMessage(t, h.run(t), CheckHealth); msg != "The app does not answer /health on 127.0.0.1:3500: connection refused." {
			t.Errorf("message = %q", msg)
		}
	})
	t.Run("status unreachable", func(t *testing.T) {
		h := newHarness(t)
		h.probes.statusErr = errors.New("HTTP 401")
		if msg := failMessage(t, h.run(t), CheckHealth); !strings.Contains(msg, "/_internal/status") || !strings.Contains(msg, "HTTP 401") {
			t.Errorf("message = %q", msg)
		}
	})
	t.Run("not ready", func(t *testing.T) {
		h := newHarness(t)
		h.probes.status.WorkerLockHeld = false
		h.probes.status.DBOk = false
		msg := failMessage(t, h.run(t), CheckHealth)
		if !strings.Contains(msg, "the database does not answer, it does not hold the workflow worker lock") {
			t.Errorf("message = %q", msg)
		}
	})
	t.Run("web build missing", func(t *testing.T) {
		h := newHarness(t)
		h.probes.status.WebBuildPresent = false
		failMessage(t, h.run(t), CheckHealth)
	})
}

func TestPublicCheck(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Instance.Domain = "" })
	if r := h.run(t)[CheckPublic]; r.Status != StatusSkipped {
		t.Errorf("public without a domain = %+v", r)
	}
	for _, u := range h.probes.healthURLs {
		if strings.HasPrefix(u, "https://") {
			t.Errorf("probed %s without a domain", u)
		}
	}
}

func TestDiskAndMemoryThresholds(t *testing.T) {
	h := newHarness(t)
	h.probes.disk = sysinfo.DiskUsage{UsedBytes: 84, FreeBytes: 16} // 84%
	h.probes.mem = sysinfo.Memory{TotalBytes: 100, AvailableBytes: 10}
	r := h.run(t)
	if r[CheckDisk].Status != store.CheckOK || r[CheckMemory].Status != store.CheckOK {
		t.Errorf("at 84%% disk / 10%% memory: %+v %+v", r[CheckDisk], r[CheckMemory])
	}
	h.probes.disk = sysinfo.DiskUsage{UsedBytes: 841, FreeBytes: 159} // 84.1% -> df says 85%
	h.probes.mem = sysinfo.Memory{TotalBytes: 1000, AvailableBytes: 99}
	r = h.run(t)
	if msg := failMessage(t, r, CheckDisk); msg != "The disk is 85% full." {
		t.Errorf("disk message = %q", msg)
	}
	if msg := failMessage(t, r, CheckMemory); msg != "Less than 10% of memory is free." {
		t.Errorf("memory message = %q", msg)
	}

	h = newHarness(t, func(c *config.Config) { c.Sentinel.DiskAlertPercent = 95; c.Sentinel.MemoryMinFreePercent = 5 })
	h.probes.disk = sysinfo.DiskUsage{UsedBytes: 90, FreeBytes: 10}
	h.probes.mem = sysinfo.Memory{TotalBytes: 100, AvailableBytes: 6}
	r = h.run(t)
	if r[CheckDisk].Status != store.CheckOK || r[CheckMemory].Status != store.CheckOK {
		t.Errorf("configured thresholds ignored: %+v %+v", r[CheckDisk], r[CheckMemory])
	}
}

func TestBackupAge(t *testing.T) {
	h := newHarness(t)
	h.clock.advance(24 * time.Hour) // the backup ended 25h - 1m ago
	if r := h.run(t)[CheckBackup]; r.Status != store.CheckOK {
		t.Errorf("25h-old backup = %+v", r)
	}
	h.clock.advance(time.Hour + time.Minute)
	if msg := failMessage(t, h.run(t), CheckBackup); msg != "No backup in the last 26 hours. sudo journalctl -u ponder-ops" {
		t.Errorf("message = %q", msg)
	}
	// A newer failed run does not count.
	h.addBackup(t, h.clock.now().Add(-time.Minute*2), store.StatusFailed, nil)
	failMessage(t, h.run(t), CheckBackup)
	h.addBackup(t, h.clock.now().Add(-time.Minute*2), store.StatusOK, nil)
	if r := h.run(t)[CheckBackup]; r.Status != store.CheckOK {
		t.Errorf("after a fresh backup = %+v", r)
	}
}

func TestBackupWithoutAnyRunFails(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	cfg := config.DefaultConfig()
	s, err := New(Options{Config: &cfg, Store: st, Probes: healthyProbes(), Notifier: &fakeNotifier{},
		Now: func() time.Time { return t0 }, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	results, err := s.RunChecks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range results {
		switch r.Key {
		case CheckBackup:
			if r.Status != store.CheckFailing {
				t.Errorf("backup with no runs = %+v", r)
			}
		case CheckRestoreTest, CheckFailedReplies, CheckStuckReplies, CheckQueueErrors, CheckSpend:
			if r.Status != StatusSkipped {
				t.Errorf("%s with no backups and no DB = %+v, want skipped", r.Key, r)
			}
		}
	}
}

func TestBackupNeedsS3WhenConfigured(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Backup.S3.Bucket = "ponder-chat-backups" })
	// newHarness's backup has no S3 keys.
	if msg := failMessage(t, h.run(t), CheckBackup); msg != "No backup reached S3 in the last 26 hours. sudo journalctl -u ponder-ops" {
		t.Errorf("message = %q", msg)
	}
	h.addBackup(t, t0.Add(-30*time.Minute), store.StatusOK, []string{"acme/daily/2026-12-07.dump.age"})
	if r := h.run(t)[CheckBackup]; r.Status != store.CheckOK {
		t.Errorf("with an S3 upload = %+v", r)
	}
	// A newer local-only (pre-update) dump does not hide the S3 upload.
	h.addBackup(t, t0.Add(-10*time.Minute), store.StatusOK, nil)
	if r := h.run(t)[CheckBackup]; r.Status != store.CheckOK {
		t.Errorf("after a local-only dump = %+v", r)
	}
	// The S3 upload ages out even though local dumps go on.
	h.clock.advance(26 * time.Hour)
	h.addBackup(t, h.clock.now().Add(-5*time.Minute), store.StatusOK, nil)
	failMessage(t, h.run(t), CheckBackup)
}

func TestRestoreTestAge(t *testing.T) {
	h := newHarness(t) // restore test 1 day ago
	if r := h.run(t)[CheckRestoreTest]; r.Status != store.CheckOK {
		t.Errorf("1-day-old restore test = %+v", r)
	}
	h.clock.advance(7 * 24 * time.Hour)
	h.addBackup(t, h.clock.now(), store.StatusOK, nil)
	if msg := failMessage(t, h.run(t), CheckRestoreTest); msg != "No successful restore test in the last 8 days. sudo journalctl -u ponder-ops" {
		t.Errorf("message = %q", msg)
	}
}

func TestRestoreTestGraceForNewInstall(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	clk := &clock{t: t0}
	cfg := config.DefaultConfig()
	s, _ := New(Options{Config: &cfg, Store: st, Probes: healthyProbes(), Notifier: &fakeNotifier{},
		Now: clk.now, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err := st.CreateBackupRun(context.Background(), &store.BackupRun{StartedAt: t0, Trigger: "scheduled", Status: "ok"}); err != nil {
		t.Fatal(err)
	}
	restore := func() Result {
		results, _ := s.RunChecks(context.Background())
		for _, r := range results {
			if r.Key == CheckRestoreTest {
				return r
			}
		}
		return Result{}
	}
	if r := restore(); r.Status != store.CheckOK {
		t.Errorf("first backup, no restore test yet = %+v", r)
	}
	clk.advance(8 * 24 * time.Hour)
	if r := restore(); r.Status != store.CheckFailing {
		t.Errorf("8 days after the first backup = %+v", r)
	}
}

func TestDatabaseChecks(t *testing.T) {
	h := newHarness(t)
	h.setDB((&sysinfotest.FakeDB{}).
		On("workflow.workflow_runs where status = 'failed'", int64(2)).
		On("from thread_runs where finished_at is null", int64(1)).
		On("graphile_worker._private_jobs", int64(4)).
		On("::float8 from runs", 12.345))
	r := h.run(t)
	for key, want := range map[string]string{
		CheckFailedReplies: "2 replies failed in the last 15 minutes. npx workflow inspect runs --backend @workflow/world-postgres",
		CheckStuckReplies:  "1 replies have been running for over 15 minutes.",
		CheckQueueErrors:   "4 workflow jobs failed 3 times or more.",
		CheckSpend:         "OpenRouter spend today is $12.35 (alert at $10).",
	} {
		if got := failMessage(t, r, key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	joined := strings.Join(h.db.Queries, "\n")
	for _, want := range []string{sqlFailedReplies, sqlStuckReplies, sqlQueueErrors, sqlSpendToday} {
		if !strings.Contains(joined, want) {
			t.Errorf("query not run: %s", want)
		}
	}
}

func TestSpendThreshold(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Sentinel.SpendAlertUSD = 2.5 })
	r := h.run(t)
	if r[CheckSpend].Status != store.CheckOK {
		t.Errorf("1.23 < 2.5 = %+v", r[CheckSpend])
	}
	h = newHarness(t, func(c *config.Config) { c.Sentinel.SpendAlertUSD = 1.23 })
	if msg := failMessage(t, h.run(t), CheckSpend); msg != "OpenRouter spend today is $1.23 (alert at $1.23)." {
		t.Errorf("at the limit = %q", msg)
	}
}

func TestDatabaseDownSkipsAppChecks(t *testing.T) {
	h := newHarness(t)
	h.db.Err = errors.New("connection refused")
	r := h.run(t)
	for _, key := range []string{CheckFailedReplies, CheckStuckReplies, CheckQueueErrors, CheckSpend} {
		if r[key].Status != StatusSkipped {
			t.Errorf("%s with DB down = %+v", key, r[key])
		}
	}
}

func TestDegradedReplies(t *testing.T) {
	h := newHarness(t)
	h.probes.degraded = 3
	if msg := failMessage(t, h.run(t), CheckDegradedReplies); !strings.HasPrefix(msg, "3 replies were written without memory, connectors, skills or trusted pages in the last 15 minutes.") {
		t.Errorf("message = %q", msg)
	}
	h.probes.degradedErr = errors.New("journalctl: permission denied")
	if r := h.run(t)[CheckDegradedReplies]; r.Status != StatusSkipped {
		t.Errorf("journalctl error = %+v", r)
	}
}

func TestCountDegraded(t *testing.T) {
	journal := []byte("starting\nreply degraded: memory timeout\nok\nWARN reply degraded: skills\n")
	if got := CountDegraded(journal); got != 2 {
		t.Errorf("CountDegraded = %d", got)
	}
	if got := CountDegraded(nil); got != 0 {
		t.Errorf("CountDegraded(nil) = %d", got)
	}
}

func TestGitHubTokenCheck(t *testing.T) {
	withToken := func(c *config.Config) { c.GitHub.Token = "github_pat_x" }
	for _, tc := range []struct {
		name   string
		result GitHubTokenResult
		err    error
		want   string
	}{
		{"valid", GitHubTokenResult{StatusCode: 200}, nil, store.CheckOK},
		{"expired", GitHubTokenResult{StatusCode: 401}, nil, store.CheckFailing},
		{"forbidden", GitHubTokenResult{StatusCode: 403}, nil, store.CheckFailing},
		{"no access", GitHubTokenResult{StatusCode: 404}, nil, store.CheckFailing},
		{"rate limited", GitHubTokenResult{StatusCode: 403, RateLimited: true}, nil, StatusSkipped},
		{"github down", GitHubTokenResult{StatusCode: 502}, nil, StatusSkipped},
		{"network", GitHubTokenResult{}, errors.New("dial tcp: timeout"), StatusSkipped},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t, withToken)
			h.probes.github, h.probes.githubErr = tc.result, tc.err
			r := h.run(t)[CheckGitHubToken]
			if r.Status != tc.want {
				t.Errorf("= %+v, want %s", r, tc.want)
			}
			if tc.want == store.CheckFailing && !strings.Contains(r.Message, "bwhtech/ponder_chat") {
				t.Errorf("message = %q", r.Message)
			}
		})
	}
}

func TestSystemProbesGitHubToken(t *testing.T) {
	var auth string
	status := http.StatusOK
	headers := map[string]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		if r.URL.Path != "/repos/bwhtech/ponder_chat" {
			t.Errorf("path = %s", r.URL.Path)
		}
		for k, v := range headers {
			w.Header().Set(k, v)
		}
		w.WriteHeader(status)
	}))
	defer srv.Close()
	cfg := config.DefaultConfig()
	cfg.GitHub.Token = "github_pat_x"
	p := &SystemProbes{Config: &cfg, GitHubAPI: srv.URL}
	res, err := p.GitHubToken(context.Background())
	if err != nil || res.StatusCode != 200 || auth != "Bearer github_pat_x" {
		t.Errorf("valid: %+v %v auth=%q", res, err, auth)
	}
	status = http.StatusUnauthorized
	if res, _ := p.GitHubToken(context.Background()); res.StatusCode != 401 || res.RateLimited {
		t.Errorf("401: %+v", res)
	}
	status = http.StatusForbidden
	headers["X-RateLimit-Remaining"] = "0"
	if res, _ := p.GitHubToken(context.Background()); !res.RateLimited {
		t.Errorf("rate limit: %+v", res)
	}
}

func TestSystemProbesHTTPHealthAndJournal(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			w.WriteHeader(503)
		}
	}))
	defer srv.Close()
	var cmd string
	p := &SystemProbes{Run: func(_ context.Context, name string, args ...string) ([]byte, error) {
		cmd = name + " " + strings.Join(args, " ")
		return []byte("reply degraded: x\nfine\n"), nil
	}}
	if err := p.HTTPHealth(context.Background(), srv.URL+"/health", time.Second); err != nil {
		t.Errorf("200: %v", err)
	}
	if err := p.HTTPHealth(context.Background(), srv.URL+"/nope", time.Second); err == nil || err.Error() != "HTTP 503" {
		t.Errorf("503: %v", err)
	}
	n, err := p.DegradedReplies(context.Background(), 15*time.Minute)
	if err != nil || n != 1 {
		t.Errorf("DegradedReplies = %d, %v", n, err)
	}
	if cmd != "journalctl -u ponder-chat --since -15min --no-pager -q -o cat" {
		t.Errorf("command = %q", cmd)
	}
}

// --- ntfy ---

func TestNtfy(t *testing.T) {
	var (
		gotTitle, gotPriority, gotTags, gotBody, gotMethod string
		code                                               = 200
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotTitle, gotPriority, gotTags = r.Header.Get("Title"), r.Header.Get("Priority"), r.Header.Get("Tags")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.WriteHeader(code)
	}))
	defer srv.Close()
	n := &Ntfy{URL: srv.URL + "/ponder-alerts"}
	if err := n.Notify(context.Background(), "Ponder Chat: disk (acme)", "The disk is 90% full.", PriorityHigh); err != nil {
		t.Fatal(err)
	}
	if gotMethod != "POST" || gotTitle != "Ponder Chat: disk (acme)" || gotPriority != "high" || gotTags != "ponder-chat" || gotBody != "The disk is 90% full." {
		t.Errorf("request: %s %q %q %q %q", gotMethod, gotTitle, gotPriority, gotTags, gotBody)
	}
	code = 500
	if err := n.Notify(context.Background(), "t", "m", PriorityLow); err == nil {
		t.Error("no error for HTTP 500")
	}
	if err := (&Ntfy{}).Notify(context.Background(), "t", "m", PriorityLow); !errors.Is(err, ErrNotifyNotConfigured) {
		t.Errorf("no URL: %v", err)
	}
}

func TestEndToEndWithNtfyServer(t *testing.T) {
	var mu sync.Mutex
	var titles []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		titles = append(titles, r.Header.Get("Priority")+" "+r.Header.Get("Title"))
	}))
	defer srv.Close()
	h := newHarness(t)
	h.s.notifier = &Ntfy{URL: srv.URL}
	h.probes.inactive["ponder-chat"] = true
	h.run(t)
	h.probes.inactive["ponder-chat"] = false
	h.run(t)
	mu.Lock()
	defer mu.Unlock()
	want := "high Ponder Chat: service-ponder-chat (acme)|low Ponder Chat: service-ponder-chat resolved (acme)"
	if strings.Join(titles, "|") != want {
		t.Errorf("ntfy got %q", titles)
	}
}

// --- test alert ---

func TestSendTestAlert(t *testing.T) {
	h := newHarness(t)
	res, err := h.s.SendTestAlert(context.Background(), "ops@acme.org")
	if err != nil || !res.OK || !res.Notified {
		t.Fatalf("= %+v, %v", res, err)
	}
	got := h.notify.take()
	if len(got) != 1 || got[0].title != "Ponder Chat: test alert (acme)" || !strings.Contains(got[0].message, "ops@acme.org") {
		t.Errorf("sent %+v", got)
	}
	ev := h.events(t)
	if len(ev) != 1 || ev[0].EventType != EventTest || !strings.Contains(ev[0].Message, "ops@acme.org") {
		t.Errorf("events = %+v", ev)
	}

	h.s.notifier = &Ntfy{}
	res, err = h.s.SendTestAlert(context.Background(), "ops@acme.org")
	if err != nil || !res.OK || res.Notified || !strings.Contains(res.Message, "notify_url") {
		t.Errorf("unconfigured = %+v, %v", res, err)
	}

	h.s.notifier = &fakeNotifier{err: errors.New("HTTP 403")}
	res, _ = h.s.SendTestAlert(context.Background(), "")
	if res.OK || res.Notified || !strings.Contains(res.Message, "HTTP 403") {
		t.Errorf("failing = %+v", res)
	}
}

// --- daily summary ---

func summaryDB() *sysinfotest.FakeDB {
	return (&sysinfotest.FakeDB{}).
		On(`count(distinct "user") from runs`, int64(7)).
		On("from charged_runs where created_at > now() - interval '1 day'", int64(120)).
		On("workflow.workflow_runs where created_at > now() - interval '1 day' and status = 'failed'", int64(2)).
		On("workflow.workflow_runs where created_at > now() - interval '1 day'", int64(95)).
		On("to_char(coalesce(sum(cost_usd), 0), 'FM990.00')", "3.21").
		On("string_agg(format(", "a@acme.org $1.500, b@acme.org $0.900, c@acme.org $0.300").
		On("with s as (select default_daily_credits", int64(1)).
		On("from credit_requests where status = 'pending'", int64(0)).
		On("from allowed_emails", int64(40)).
		On("select count(*) from users", int64(31))
}

func TestDailySummaryFormat(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Backup.S3.Bucket = "b" })
	h.setDB(summaryDB())
	h.addBackup(t, time.Date(2026, 12, 7, 3, 0, 0, 0, time.UTC), store.StatusOK, []string{"k"})
	text, err := h.s.RunDailySummary(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := "Last 24 hours: 7 people, 95 replies (2 failed), 120 model calls, $3.21 on OpenRouter.\n" +
		"Top: a@acme.org $1.500, b@acme.org $0.900, c@acme.org $0.300\n" +
		"Out of credits today: 1. Requests for more credits waiting: 0. Invited: 40, signed up: 31.\n" +
		"Disk 40%. Last backup 2026-12-07T03:01:00Z (on S3), last restore test 2026-12-06T03:30:00Z."
	if text != want {
		t.Errorf("summary =\n%s\nwant\n%s", text, want)
	}
	got := h.notify.take()
	if len(got) != 1 || got[0].message != want || got[0].priority != PriorityLow || got[0].title != "Ponder Chat: daily summary (acme)" {
		t.Errorf("sent %+v", got)
	}
	ev := h.events(t)
	if len(ev) != 1 || ev[0].EventType != store.EventDailySummary || ev[0].CheckKey != CheckDailySummary || ev[0].Message != want {
		t.Errorf("events = %+v", ev)
	}
	joined := strings.Join(h.db.Queries, "\n")
	for _, q := range []string{sqlDailyUsers, sqlDailyCalls, sqlDailyReplies, sqlDailyFailed, sqlDailyCost, sqlDailyTop, sqlDailyOutOfCredits, sqlDailyRequests, sqlDailyInvited, sqlDailySignedUp} {
		if !strings.Contains(joined, q) {
			t.Errorf("query not run: %s", q)
		}
	}
}

func TestDailySummaryQueriesMatchSentinelSh(t *testing.T) {
	// The SQL is sentinel.sh's, with the shell's \" and \$ unescaped.
	wantTop := `select string_agg(format('%s $%s', coalesce(u.email, r."user"), to_char(r.cost, 'FM990.000')), ', ') from (select "user", sum(cost_usd) cost from runs where created_at > now() - interval '1 day' group by 1 order by 2 desc nulls last limit 3) r left join users u on u.id = r."user"`
	if sqlDailyTop != wantTop {
		t.Errorf("top spenders query drifted:\n%s", sqlDailyTop)
	}
	wantCalls := `select count(*) from charged_runs where created_at > now() - interval '1 day' and function_id = 'chat' and finish_reason <> 'stopped'`
	if sqlDailyCalls != wantCalls {
		t.Errorf("model calls query drifted:\n%s", sqlDailyCalls)
	}
}

func TestDailySummaryEmptyValues(t *testing.T) {
	h := newHarness(t)
	h.setDB((&sysinfotest.FakeDB{}).
		On("string_agg(format(", nil).             // NULL: nobody spent
		On("credit_requests", nil).                // NULL
		OnErr("", errors.New("relation missing"))) // everything else fails
	h.s.store = emptyBackups{h.store}
	text, _ := h.s.RunDailySummary(context.Background())
	want := "Last 24 hours: ? people, ? replies (? failed), ? model calls, $? on OpenRouter.\n" +
		"Top: none\n" +
		"Out of credits today: ?. Requests for more credits waiting: 0. Invited: ?, signed up: ?.\n" +
		"Disk 40%. Last backup never, last restore test never."
	if text != want {
		t.Errorf("summary =\n%s\nwant\n%s", text, want)
	}
}

type emptyBackups struct{ *store.Store }

func (emptyBackups) ListBackupRuns(context.Context, int) ([]store.BackupRun, error) {
	return nil, nil
}
func (emptyBackups) LatestSuccessfulRestoreTest(context.Context) (store.RestoreTest, error) {
	return store.RestoreTest{}, store.ErrNotFound
}

func TestDailySummaryBackupS3Status(t *testing.T) {
	h := newHarness(t) // no S3, backup without keys
	if got := h.s.lastBackupText(context.Background()); got != "2026-12-07T02:31:00Z (local only)" {
		t.Errorf("local = %q", got)
	}
	h.cfg.Backup.S3.Bucket = "b"
	if got := h.s.lastBackupText(context.Background()); got != "2026-12-07T02:31:00Z (not on S3)" {
		t.Errorf("not on S3 = %q", got)
	}
}

// --- scheduling ---

func TestLoadLocationAsiaKolkata(t *testing.T) {
	t.Setenv("ZONEINFO", filepath.Join(t.TempDir(), "missing.zip"))
	loc, err := LoadLocation("Asia/Kolkata")
	if err != nil {
		t.Fatal(err)
	}
	_, offset := time.Date(2026, 12, 7, 0, 0, 0, 0, loc).Zone()
	if offset != 5*3600+30*60 {
		t.Errorf("offset = %d", offset)
	}
	if _, err := LoadLocation("Mars/Olympus"); err == nil {
		t.Error("no error for a bad zone")
	}
	if loc, _ := LoadLocation(""); loc != time.UTC {
		t.Error("empty zone is not UTC")
	}
}

func TestNextDailyRun(t *testing.T) {
	ist, _ := LoadLocation("Asia/Kolkata")
	for _, tc := range []struct{ now, want time.Time }{
		// 03:00 UTC = 08:30 IST: today 09:00 IST = 03:30 UTC.
		{time.Date(2026, 12, 7, 3, 0, 0, 0, time.UTC), time.Date(2026, 12, 7, 3, 30, 0, 0, time.UTC)},
		// Exactly 09:00 IST: tomorrow.
		{time.Date(2026, 12, 7, 3, 30, 0, 0, time.UTC), time.Date(2026, 12, 8, 3, 30, 0, 0, time.UTC)},
		// 20:00 UTC = 01:30 IST next day: that day's 09:00 IST.
		{time.Date(2026, 12, 7, 20, 0, 0, 0, time.UTC), time.Date(2026, 12, 8, 3, 30, 0, 0, time.UTC)},
		// Month end.
		{time.Date(2026, 12, 31, 4, 0, 0, 0, time.UTC), time.Date(2027, 1, 1, 3, 30, 0, 0, time.UTC)},
	} {
		if got := NextDailyRun(tc.now, 9, 0, ist); !got.Equal(tc.want) {
			t.Errorf("NextDailyRun(%s) = %s, want %s", tc.now, got.UTC(), tc.want)
		}
	}
	// A DST zone: 09:00 New York is 14:00 UTC in winter, 13:00 in summer.
	ny, _ := LoadLocation("America/New_York")
	if got := NextDailyRun(time.Date(2026, 3, 7, 15, 0, 0, 0, time.UTC), 9, 0, ny); !got.Equal(time.Date(2026, 3, 8, 13, 0, 0, 0, time.UTC)) {
		t.Errorf("across DST = %s", got.UTC())
	}
}

func TestParseClock(t *testing.T) {
	h, m, err := ParseClock("09:00")
	if err != nil || h != 9 || m != 0 {
		t.Errorf("09:00 = %d %d %v", h, m, err)
	}
	for _, bad := range []string{"9am", "25:00", "", "09:60"} {
		if _, _, err := ParseClock(bad); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
}

type countingProbes struct {
	*fakeProbes
	runs atomic.Int32
}

func (c *countingProbes) ServiceActive(ctx context.Context, unit string) bool {
	if unit == "ponder-chat" {
		c.runs.Add(1)
	}
	return c.fakeProbes.ServiceActive(ctx, unit)
}

func TestSchedulerRunsChecksAndStops(t *testing.T) {
	h := newHarness(t)
	probes := &countingProbes{fakeProbes: h.probes}
	h.s.probes = probes
	h.s.interval = 10 * time.Millisecond
	h.s.initialDelay = 0
	ctx, cancel := context.WithCancel(context.Background())
	done, err := h.s.StartScheduler(ctx)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.After(5 * time.Second)
	for probes.runs.Load() < 3 {
		select {
		case <-deadline:
			t.Fatalf("only %d check runs", probes.runs.Load())
		case <-time.After(5 * time.Millisecond):
		}
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("scheduler did not stop")
	}
}

func TestSchedulerSendsDailySummaryOnTime(t *testing.T) {
	h := newHarness(t, func(c *config.Config) {
		c.Sentinel.DailySummaryTZ = "Asia/Kolkata"
		c.Sentinel.DailySummaryTime = "09:00"
	})
	// 50ms before 09:00 IST on the real clock.
	target := NextDailyRun(time.Now(), 9, 0, mustLoc(t, "Asia/Kolkata"))
	offset := target.Sub(time.Now()) - 50*time.Millisecond
	h.s.now = func() time.Time { return time.Now().Add(offset) }
	h.s.interval = time.Hour
	h.s.initialDelay = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done, err := h.s.StartScheduler(ctx)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.After(5 * time.Second)
	for {
		if ev := h.events(t); len(ev) > 0 {
			if ev[0].EventType != store.EventDailySummary {
				t.Errorf("event = %+v", ev[0])
			}
			break
		}
		select {
		case <-deadline:
			t.Fatal("no daily summary")
		case <-time.After(10 * time.Millisecond):
		}
	}
	cancel()
	<-done
}

func TestSchedulerRejectsBadConfig(t *testing.T) {
	h := newHarness(t, func(c *config.Config) { c.Sentinel.DailySummaryTZ = "Nowhere/Land" })
	if _, err := h.s.StartScheduler(context.Background()); err == nil {
		t.Error("no error for a bad zone")
	}
	h = newHarness(t, func(c *config.Config) { c.Sentinel.DailySummaryTime = "nine" })
	if _, err := h.s.StartScheduler(context.Background()); err == nil {
		t.Error("no error for a bad time")
	}
}

func mustLoc(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func TestNewRequiresDependencies(t *testing.T) {
	if _, err := New(Options{}); err == nil {
		t.Error("no error without Config/Store/Probes")
	}
}
