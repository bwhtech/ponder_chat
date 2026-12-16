package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func openTest(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "nested", "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func ptr[T any](v T) *T { return &v }

var t0 = time.Date(2026, 12, 7, 2, 15, 0, 0, time.UTC)

func TestOpenSetsPragmasAndIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	var mode string
	if err := s.db.QueryRowContext(ctx, "pragma journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Errorf("journal_mode = %q, %v", mode, err)
	}
	var fk, busy int
	if err := s.db.QueryRowContext(ctx, "pragma foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Errorf("foreign_keys = %d, %v", fk, err)
	}
	if err := s.db.QueryRowContext(ctx, "pragma busy_timeout").Scan(&busy); err != nil || busy != 5000 {
		t.Errorf("busy_timeout = %d, %v", busy, err)
	}
	if err := s.CreateBackupRun(ctx, &BackupRun{Trigger: TriggerManual}); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopening runs migrations again without losing data.
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	runs, err := s.ListBackupRuns(ctx, 10)
	if err != nil || len(runs) != 1 {
		t.Fatalf("runs after reopen = %v, %v", runs, err)
	}
	for _, table := range []string{"backup_runs", "restore_tests", "deploy_runs", "sentinel_checks", "sentinel_events", "github_release_cache"} {
		var n int
		if err := s.db.QueryRowContext(ctx, "select count(*) from sqlite_master where type = 'table' and name = ?", table).Scan(&n); err != nil || n != 1 {
			t.Errorf("table %s missing", table)
		}
	}
}

func TestBackupRunLifecycle(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	run := BackupRun{Trigger: TriggerScheduled, StartedAt: t0, ReleaseVersion: "v1.4.0"}
	if err := s.CreateBackupRun(ctx, &run); err != nil {
		t.Fatal(err)
	}
	if run.ID == "" || run.Status != StatusRunning {
		t.Fatalf("defaults not filled: %+v", run)
	}

	got, err := s.GetBackupRun(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got.StartedAt.Equal(t0) || got.FinishedAt != nil || len(got.S3Keys) != 0 || got.S3Keys == nil {
		t.Errorf("fresh run = %+v", got)
	}

	run.Status = StatusOK
	run.FinishedAt = ptr(t0.Add(90 * time.Second))
	run.LocalPath = "/var/backups/ponder-chat/acme-20261207.dump"
	run.S3Keys = []string{"daily/acme/2026-12-07.dump.age", "weekly/acme/2026-12-07.dump.age"}
	run.Tiers = []string{"daily", "weekly"}
	run.UnencryptedBytes = ptr(int64(1_000_000))
	run.EncryptedBytes = ptr(int64(1_000_200))
	run.SHA256 = strings.Repeat("ab", 32)
	if err := s.UpdateBackupRun(ctx, run); err != nil {
		t.Fatal(err)
	}

	got, err = s.GetBackupRun(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusOK || !got.FinishedAt.Equal(t0.Add(90*time.Second)) || *got.EncryptedBytes != 1_000_200 {
		t.Errorf("updated run = %+v", got)
	}
	if strings.Join(got.S3Keys, ",") != "daily/acme/2026-12-07.dump.age,weekly/acme/2026-12-07.dump.age" || strings.Join(got.Tiers, ",") != "daily,weekly" {
		t.Errorf("lists = %v %v", got.S3Keys, got.Tiers)
	}

	if err := s.UpdateBackupRun(ctx, BackupRun{ID: "missing", Status: StatusOK}); !errors.Is(err, ErrNotFound) {
		t.Errorf("update missing = %v", err)
	}
	if _, err := s.GetBackupRun(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("get missing = %v", err)
	}
	if err := s.CreateBackupRun(ctx, &BackupRun{}); err == nil {
		t.Error("run without trigger accepted")
	}
}

func TestBackupRunJSONIsCamelCase(t *testing.T) {
	raw, err := json.Marshal(BackupRun{ID: "x", StartedAt: t0, Trigger: TriggerManual, Status: StatusOK, S3Keys: []string{}, Tiers: []string{}, UnencryptedBytes: ptr(int64(5))})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"startedAt"`, `"s3Keys"`, `"unencryptedBytes":5`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("%s missing from %s", key, raw)
		}
	}
}

func TestListBackupRunsNewestFirstAndLatestSuccessful(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	if _, err := s.LatestSuccessfulBackupRun(ctx); !errors.Is(err, ErrNotFound) {
		t.Errorf("latest on empty db = %v", err)
	}
	// Sub-second and whole-second timestamps must still sort correctly.
	for i, spec := range []struct {
		offset time.Duration
		status string
	}{
		{0, StatusOK},
		{time.Second, StatusOK},
		{1500 * time.Millisecond, StatusFailed},
		{2 * time.Second, StatusRunning},
	} {
		run := BackupRun{Trigger: TriggerScheduled, StartedAt: t0.Add(spec.offset), Status: spec.status, ReleaseVersion: string(rune('a' + i))}
		if err := s.CreateBackupRun(ctx, &run); err != nil {
			t.Fatal(err)
		}
	}

	runs, err := s.ListBackupRuns(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	var order []string
	for _, r := range runs {
		order = append(order, r.ReleaseVersion)
	}
	if strings.Join(order, "") != "dcba" {
		t.Errorf("order = %v", order)
	}
	if limited, _ := s.ListBackupRuns(ctx, 2); len(limited) != 2 {
		t.Errorf("limit ignored: %d", len(limited))
	}

	latest, err := s.LatestSuccessfulBackupRun(ctx)
	if err != nil || latest.ReleaseVersion != "b" {
		t.Errorf("latest successful = %+v, %v", latest, err)
	}
}

func TestRestoreTestLifecycle(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	if _, err := s.LatestSuccessfulRestoreTest(ctx); !errors.Is(err, ErrNotFound) {
		t.Errorf("latest on empty db = %v", err)
	}
	failed := RestoreTest{BackupSource: "old.dump", StartedAt: t0, Status: StatusFailed, Error: "pg_restore: bad header"}
	if err := s.CreateRestoreTest(ctx, &failed); err != nil {
		t.Fatal(err)
	}
	test := RestoreTest{BackupSource: "daily/acme/2026-12-07.dump.age", StartedAt: t0.Add(time.Hour)}
	if err := s.CreateRestoreTest(ctx, &test); err != nil {
		t.Fatal(err)
	}
	if test.ID == "" || test.Status != StatusRunning {
		t.Fatalf("defaults not filled: %+v", test)
	}
	test.Status = StatusOK
	test.FinishedAt = ptr(t0.Add(time.Hour + time.Minute))
	test.ThreadsCount, test.UsersCount, test.WorkspacesCount = ptr(int64(120)), ptr(int64(8)), ptr(int64(3))
	test.MemoriesCount = ptr(int64(57))
	if err := s.UpdateRestoreTest(ctx, test); err != nil {
		t.Fatal(err)
	}

	tests, err := s.ListRestoreTests(ctx, 0)
	if err != nil || len(tests) != 2 {
		t.Fatalf("list = %v, %v", tests, err)
	}
	if tests[0].ID != test.ID || *tests[0].ThreadsCount != 120 || tests[1].Error != "pg_restore: bad header" {
		t.Errorf("tests = %+v", tests)
	}
	latest, err := s.LatestSuccessfulRestoreTest(ctx)
	if err != nil || latest.ID != test.ID || *latest.WorkspacesCount != 3 || latest.MemoriesCount == nil || *latest.MemoriesCount != 57 {
		t.Errorf("latest = %+v, %v", latest, err)
	}
	if err := s.UpdateRestoreTest(ctx, RestoreTest{ID: "missing"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("update missing = %v", err)
	}
	if err := s.CreateRestoreTest(ctx, &RestoreTest{}); err == nil {
		t.Error("restore test without source accepted")
	}
}

func TestDeployRunLifecycle(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	backup := BackupRun{Trigger: TriggerPreUpdate, Status: StatusOK}
	if err := s.CreateBackupRun(ctx, &backup); err != nil {
		t.Fatal(err)
	}
	run := DeployRun{
		Actor: "ops@acme.org", Target: TargetPonderChat, FromVersion: "v1.3.0", ToVersion: "v1.4.0",
		PreBackupID: backup.ID, StartedAt: t0,
		Steps: []DeployStep{{Name: "download", Status: StepPending}, {Name: "verify", Status: StepPending}},
	}
	if err := s.TryStartDeployRun(ctx, &run); err != nil {
		t.Fatal(err)
	}
	if run.ID == "" || run.Status != StatusRunning {
		t.Fatalf("defaults not filled: %+v", run)
	}

	run.Steps[0] = DeployStep{Name: "download", Status: StepOK, Message: "12 MB", StartedAt: ptr(t0), FinishedAt: ptr(t0.Add(time.Second))}
	run.Steps[1].Status = StepFailed
	run.Status = StatusFailed
	run.Error = "sha256 mismatch"
	run.FinishedAt = ptr(t0.Add(2 * time.Second))
	if err := s.UpdateDeployRun(ctx, run); err != nil {
		t.Fatal(err)
	}

	got, err := s.GetDeployRun(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusFailed || got.Error != "sha256 mismatch" || got.PreBackupID != backup.ID || got.FromVersion != "v1.3.0" {
		t.Errorf("deploy = %+v", got)
	}
	if len(got.Steps) != 2 || got.Steps[0].Message != "12 MB" || !got.Steps[0].FinishedAt.Equal(t0.Add(time.Second)) || got.Steps[1].Status != StepFailed {
		t.Errorf("steps = %+v", got.Steps)
	}

	list, err := s.ListDeployRuns(ctx, 10)
	if err != nil || len(list) != 1 || list[0].ID != run.ID {
		t.Errorf("list = %v, %v", list, err)
	}
	if _, err := s.GetDeployRun(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("get missing = %v", err)
	}
	if err := s.UpdateDeployRun(ctx, DeployRun{ID: "missing", ToVersion: "v1", Status: StatusOK}); !errors.Is(err, ErrNotFound) {
		t.Errorf("update missing = %v", err)
	}
}

func TestDeployRunPreBackupMustExist(t *testing.T) {
	s := openTest(t)
	run := DeployRun{Actor: "a", Target: TargetPonderChat, ToVersion: "v1", PreBackupID: "no-such-backup"}
	if err := s.TryStartDeployRun(context.Background(), &run); err == nil {
		t.Error("foreign key to backup_runs not enforced")
	}
}

// One update at a time across targets: a ponder-ops self-update restarts the
// console, so it must never overlap a Ponder Chat deploy or rollback.
func TestTryStartDeployRunRefusesASecondRunningDeployOfAnyTarget(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	first := DeployRun{Actor: "a", Target: TargetPonderChat, ToVersion: "v1.4.0"}
	if err := s.TryStartDeployRun(ctx, &first); err != nil {
		t.Fatal(err)
	}
	second := DeployRun{Actor: "b", Target: TargetPonderChat, ToVersion: "v1.5.0"}
	if err := s.TryStartDeployRun(ctx, &second); !errors.Is(err, ErrDeployInProgress) {
		t.Fatalf("second deploy = %v, want ErrDeployInProgress", err)
	}
	self := DeployRun{Actor: "a", Target: TargetPonderOps, ToVersion: "ops/v0.2.0"}
	if err := s.TryStartDeployRun(ctx, &self); !errors.Is(err, ErrDeployInProgress) {
		t.Fatalf("ponder-ops deploy during a ponder-chat deploy = %v, want ErrDeployInProgress", err)
	}

	first.Status = StatusOK
	first.FinishedAt = ptr(time.Now())
	if err := s.UpdateDeployRun(ctx, first); err != nil {
		t.Fatal(err)
	}
	if err := s.TryStartDeployRun(ctx, &self); err != nil {
		t.Fatalf("ponder-ops deploy after the ponder-chat deploy finished = %v", err)
	}
	if err := s.TryStartDeployRun(ctx, &second); !errors.Is(err, ErrDeployInProgress) {
		t.Fatalf("ponder-chat deploy during a ponder-ops deploy = %v, want ErrDeployInProgress", err)
	}
}

// The database backs the check up: a second running row of another target
// is refused by the unique index too.
func TestOneRunningDeployIsEnforcedByTheDatabase(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	insert := func(id, target string) error {
		_, err := s.db.ExecContext(ctx, `insert into deploy_runs (id, started_at, actor, target, to_version, status) values (?, ?, 'a', ?, 'v1', 'running')`,
			id, formatTime(t0), target)
		return err
	}
	if err := insert("one", TargetPonderChat); err != nil {
		t.Fatal(err)
	}
	if err := insert("two", TargetPonderOps); !isUniqueViolation(err) {
		t.Fatalf("second running row = %v, want a unique violation", err)
	}
}

// An ops.db from before the migrations: the v1 lock was per target, so it may
// hold a running row of each. Opening it upgrades the schema and fails those
// rows (the process that ran them is gone).
func TestMigrateFromV1(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, stmt := range []string{
		migrations[0],
		"pragma user_version = 1",
		`insert into deploy_runs (id, started_at, actor, target, to_version, status) values ('chat', '` + formatTime(t0) + `', 'a', 'ponder-chat', 'v1', 'running')`,
		`insert into deploy_runs (id, started_at, actor, target, to_version, status) values ('ops', '` + formatTime(t0) + `', 'a', 'ponder-ops', 'ops/v1', 'running')`,
		`insert into restore_tests (id, started_at, backup_source, status, threads_count) values ('old', '` + formatTime(t0) + `', 'x.dump', 'ok', 4)`,
	} {
		if _, err := raw.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	s, err := Open(path)
	if err != nil {
		t.Fatalf("open a v1 ops.db: %v", err)
	}
	defer s.Close()
	for _, id := range []string{"chat", "ops"} {
		run, err := s.GetDeployRun(ctx, id)
		if err != nil || run.Status != StatusFailed || !strings.Contains(run.Error, "interrupted") {
			t.Errorf("deploy %s = %+v, %v", id, run, err)
		}
	}
	tests, err := s.ListRestoreTests(ctx, 10)
	if err != nil || len(tests) != 1 || tests[0].MemoriesCount != nil || *tests[0].ThreadsCount != 4 {
		t.Errorf("restore tests after migration = %+v, %v", tests, err)
	}
	if err := s.TryStartDeployRun(ctx, &DeployRun{Actor: "a", Target: TargetPonderOps, ToVersion: "ops/v2"}); err != nil {
		t.Fatal(err)
	}
	if err := s.TryStartDeployRun(ctx, &DeployRun{Actor: "a", Target: TargetPonderChat, ToVersion: "v2"}); !errors.Is(err, ErrDeployInProgress) {
		t.Errorf("second target after migration = %v, want ErrDeployInProgress", err)
	}
}

func TestTryStartDeployRunIsRaceFree(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	const workers = 12
	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		started   int
		inFlight  int
		otherErrs []error
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			run := DeployRun{Actor: "racer", Target: TargetPonderChat, ToVersion: "v2"}
			err := s.TryStartDeployRun(ctx, &run)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				started++
			case errors.Is(err, ErrDeployInProgress):
				inFlight++
			default:
				otherErrs = append(otherErrs, err)
			}
		}()
	}
	wg.Wait()
	if started != 1 || inFlight != workers-1 || len(otherErrs) > 0 {
		t.Fatalf("started=%d inFlight=%d errs=%v", started, inFlight, otherErrs)
	}
}

func TestFailInterruptedRunsReleasesDeployLock(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	deploy := DeployRun{Actor: "a", Target: TargetPonderChat, ToVersion: "v1"}
	backup := BackupRun{Trigger: TriggerManual}
	test := RestoreTest{BackupSource: "x.dump"}
	done := BackupRun{Trigger: TriggerManual, Status: StatusOK}
	for _, err := range []error{
		s.TryStartDeployRun(ctx, &deploy), s.CreateBackupRun(ctx, &backup),
		s.CreateRestoreTest(ctx, &test), s.CreateBackupRun(ctx, &done),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}

	n, err := s.FailInterruptedRuns(ctx)
	if err != nil || n != 3 {
		t.Fatalf("FailInterruptedRuns = %d, %v", n, err)
	}
	got, _ := s.GetDeployRun(ctx, deploy.ID)
	if got.Status != StatusFailed || got.FinishedAt == nil || !strings.Contains(got.Error, "interrupted") {
		t.Errorf("interrupted deploy = %+v", got)
	}
	if b, _ := s.GetBackupRun(ctx, done.ID); b.Status != StatusOK || b.Error != "" {
		t.Errorf("finished backup touched: %+v", b)
	}
	next := DeployRun{Actor: "a", Target: TargetPonderChat, ToVersion: "v2"}
	if err := s.TryStartDeployRun(ctx, &next); err != nil {
		t.Errorf("deploy lock still held: %v", err)
	}
}

func TestSentinelChecks(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	if _, err := s.GetSentinelCheck(ctx, "disk"); !errors.Is(err, ErrNotFound) {
		t.Errorf("get missing = %v", err)
	}
	failing := SentinelCheck{CheckKey: "disk", Status: CheckFailing, Message: "91% used", CheckedAt: t0, FailingSince: ptr(t0), LastAlertedAt: ptr(t0)}
	if err := s.UpsertSentinelCheck(ctx, failing); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertSentinelCheck(ctx, SentinelCheck{CheckKey: "backup", Status: CheckOK, CheckedAt: t0}); err != nil {
		t.Fatal(err)
	}

	got, err := s.GetSentinelCheck(ctx, "disk")
	if err != nil || got.Message != "91% used" || !got.FailingSince.Equal(t0) {
		t.Errorf("disk = %+v, %v", got, err)
	}

	resolved := SentinelCheck{CheckKey: "disk", Status: CheckOK, Message: "60% used", CheckedAt: t0.Add(5 * time.Minute)}
	if err := s.UpsertSentinelCheck(ctx, resolved); err != nil {
		t.Fatal(err)
	}
	got, _ = s.GetSentinelCheck(ctx, "disk")
	if got.Status != CheckOK || got.FailingSince != nil || got.LastAlertedAt != nil || !got.CheckedAt.Equal(t0.Add(5*time.Minute)) {
		t.Errorf("resolved disk = %+v", got)
	}

	checks, err := s.ListSentinelChecks(ctx)
	if err != nil || len(checks) != 2 || checks[0].CheckKey != "backup" || checks[1].CheckKey != "disk" {
		t.Errorf("checks = %+v, %v", checks, err)
	}
	if err := s.UpsertSentinelCheck(ctx, SentinelCheck{CheckKey: "x"}); err == nil {
		t.Error("check without status accepted")
	}
}

func TestSentinelEvents(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()

	for i, typ := range []string{EventAlert, EventRepeat, EventResolved} {
		event := SentinelEvent{CheckKey: "health", EventType: typ, Message: typ, CreatedAt: t0.Add(time.Duration(i) * time.Hour)}
		if err := s.RecordSentinelEvent(ctx, &event); err != nil {
			t.Fatal(err)
		}
		if event.ID != int64(i+1) {
			t.Errorf("event id = %d", event.ID)
		}
	}
	events, err := s.ListSentinelEvents(ctx, 2)
	if err != nil || len(events) != 2 || events[0].EventType != EventResolved || events[1].EventType != EventRepeat {
		t.Errorf("events = %+v, %v", events, err)
	}
	if err := s.RecordSentinelEvent(ctx, &SentinelEvent{}); err == nil {
		t.Error("event without key accepted")
	}
}

func TestGitHubReleaseCache(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ops.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	if _, _, err := s.LoadGitHubReleases(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty load = %v, want ErrNotFound", err)
	}
	if err := s.SaveGitHubReleases(ctx, nil, t0); err == nil {
		t.Error("empty payload accepted")
	}

	first := []byte(`[{"tag_name":"v1.3.0"}]`)
	if err := s.SaveGitHubReleases(ctx, first, t0); err != nil {
		t.Fatal(err)
	}
	got, syncedAt, err := s.LoadGitHubReleases(ctx)
	if err != nil || string(got) != string(first) || !syncedAt.Equal(t0) {
		t.Fatalf("first load = %q, %v, %v", got, syncedAt, err)
	}

	second := []byte(`[{"tag_name":"v1.3.1"},{"tag_name":"v1.3.0"}]`)
	t1 := t0.Add(15 * time.Minute)
	if err := s.SaveGitHubReleases(ctx, second, t1); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopening preserves the cached releases across restarts.
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, syncedAt, err = s.LoadGitHubReleases(ctx)
	if err != nil || string(got) != string(second) || !syncedAt.Equal(t1) {
		t.Fatalf("reopened load = %q, %v, %v", got, syncedAt, err)
	}
}
