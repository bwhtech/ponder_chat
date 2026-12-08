package backup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

func writeDumps(t *testing.T, dir string, names ...string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, n := range names {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRestoreTestUsesNewestPlainDumpAndRecordsCounts(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir,
		"ponder_chat-20261204-021500-scheduled.dump",
		"ponder_chat-20261205-021500-scheduled.dump",
		"ponder_chat-20261206-021500-scheduled.dump.age")
	test, err := h.m.RunRestoreTest(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(h.dir, "ponder_chat-20261205-021500-scheduled.dump")
	if !reflect.DeepEqual(h.restorer.paths, []string{want}) {
		t.Fatalf("restored %v", h.restorer.paths)
	}
	tests, err := h.st.ListRestoreTests(context.Background(), 10)
	if err != nil || len(tests) != 1 {
		t.Fatalf("tests %v err %v", tests, err)
	}
	got := tests[0]
	if got.ID != test.ID || got.Status != store.StatusOK || got.BackupSource != filepath.Base(want) ||
		*got.ThreadsCount != 42 || *got.UsersCount != 7 || *got.WorkspacesCount != 3 || got.MemoriesCount == nil ||
		*got.MemoriesCount != 11 || got.FinishedAt == nil {
		t.Fatalf("stored %+v", got)
	}
}

func TestRestoreTestRefusesEncryptedOnlyDumps(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-scheduled.dump.age")
	test, err := h.m.RunRestoreTest(context.Background(), "")
	if err == nil || !strings.Contains(err.Error(), "private key") {
		t.Fatalf("err = %v", err)
	}
	if len(h.restorer.paths) != 0 || test.Status != store.StatusFailed {
		t.Fatalf("test %+v paths %v", test, h.restorer.paths)
	}
	// Recorded, so the sentinel and the UI see the failed weekly test.
	latest, _ := h.st.ListRestoreTests(context.Background(), 1)
	if len(latest) != 1 || latest[0].Status != store.StatusFailed {
		t.Fatalf("stored %v", latest)
	}
}

func TestRestoreTestRejectsBadSourcesWithoutRecording(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-scheduled.dump.age", "notes.txt")
	for _, source := range []string{
		"ponder_chat-20261206-021500-scheduled.dump.age",
		"../../etc/passwd",
		"notes.txt",
		"ponder_chat-20261201-021500-scheduled.dump", // missing
	} {
		if _, err := h.m.RunRestoreTest(context.Background(), source); err == nil {
			t.Errorf("accepted source %q", source)
		}
	}
	if tests, _ := h.st.ListRestoreTests(context.Background(), 10); len(tests) != 0 {
		t.Fatalf("recorded %v", tests)
	}
}

func TestRestoreTestRecordsHelperFailure(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-manual.dump")
	h.restorer.err = errors.New("pg_restore: error")
	test, err := h.m.RunRestoreTest(context.Background(), "ponder_chat-20261206-021500-manual.dump")
	if err == nil || test.Status != store.StatusFailed || !strings.Contains(test.Error, "pg_restore") {
		t.Fatalf("test %+v err %v", test, err)
	}
}

func TestLocalDumpPath(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-manual.dump", "notes.txt")
	if err := os.Symlink("/etc/passwd", filepath.Join(h.dir, "ponder_chat-20261207-021500-manual.dump")); err != nil {
		t.Fatal(err)
	}
	path, err := h.m.LocalDumpPath("ponder_chat-20261206-021500-manual.dump")
	if err != nil || path != filepath.Join(h.dir, "ponder_chat-20261206-021500-manual.dump") {
		t.Fatalf("path %q err %v", path, err)
	}
	for _, name := range []string{
		"", "notes.txt", "../ponder_chat-20261206-021500-manual.dump", "/etc/passwd",
		"sub/ponder_chat-20261206-021500-manual.dump", "ponder_chat-20261207-021500-manual.dump",
	} {
		if _, err := h.m.LocalDumpPath(name); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
}

func TestListBackups(t *testing.T) {
	h := newHarness(t, utc("2026-11-01T02:15:00Z"), nil)
	ctx := context.Background()
	run, err := h.m.Run(ctx, store.TriggerScheduled, "v1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	// Another instance in a shared bucket must not show up.
	h.s3.objects["daily/other/ponder_chat-20261101-021500-scheduled.dump.age"] = fakeObject{data: []byte("x")}
	inv, err := h.m.ListBackups(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(inv.S3Objects) != 3 || inv.S3Error != "" || !inv.S3Enabled {
		t.Fatalf("inventory %+v", inv)
	}
	for _, o := range inv.S3Objects {
		if o.ReleaseVersion != "v1.0.0" || o.SHA256 != run.SHA256 || o.Trigger != "scheduled" ||
			o.Filename != "ponder_chat-20261101-021500-scheduled.dump.age" {
			t.Fatalf("object %+v", o)
		}
	}
	if len(inv.Tiers) != 5 || inv.Tiers["daily"].Count != 1 || inv.Tiers["weekly"].Count != 1 ||
		inv.Tiers["monthly"].Count != 1 || inv.Tiers["yearly"].Count != 0 || inv.Tiers["daily"].Latest == nil {
		t.Fatalf("tiers %+v", inv.Tiers)
	}
	if len(inv.LocalDumps) != 1 || inv.LocalDumps[0].Encrypted || len(inv.Runs) != 1 {
		t.Fatalf("local %+v runs %d", inv.LocalDumps, len(inv.Runs))
	}

	h.s3.listErr = errors.New("AccessDenied")
	inv, err = h.m.ListBackups(ctx)
	if err != nil || !strings.Contains(inv.S3Error, "AccessDenied") || len(inv.LocalDumps) != 1 || len(inv.Runs) != 1 {
		t.Fatalf("inventory with s3 down %+v err %v", inv, err)
	}
}

func TestListBackupsWithoutS3(t *testing.T) {
	h := newHarness(t, utc("2026-11-01T02:15:00Z"), func(o *Options) { o.S3 = nil })
	inv, err := h.m.ListBackups(context.Background())
	if err != nil || inv.S3Enabled || inv.S3Error == "" || inv.S3Objects == nil || inv.LocalDumps == nil {
		t.Fatalf("inventory %+v err %v", inv, err)
	}
	if _, _, err := h.m.PresignDownload(context.Background(), "daily/acme/ponder_chat-20261101-021500-scheduled.dump.age"); !errors.Is(err, ErrOffsiteDisabled) {
		t.Fatalf("presign err %v", err)
	}
}

func TestParseRestoreCounts(t *testing.T) {
	counts, err := parseRestoreCounts([]byte("restoring...\n{\"threadsCount\":5,\"usersCount\":2,\"workspacesCount\":1,\"memoriesCount\":0}\n"))
	if err != nil || *counts.ThreadsCount != 5 || *counts.UsersCount != 2 || *counts.WorkspacesCount != 1 || *counts.MemoriesCount != 0 {
		t.Fatalf("counts %+v err %v", counts, err)
	}
	for _, out := range []string{"", "ok", `{"usersCount":1}`, "{bad"} {
		if _, err := parseRestoreCounts([]byte(out)); err == nil {
			t.Errorf("parsed %q", out)
		}
	}
}

// A dump without one of the four core tables (docs/ops-console-plan.md,
// "Restore test") is not a usable backup: the helper prints null for it.
func TestParseRestoreCountsNeedsAllFourTables(t *testing.T) {
	all := map[string]string{"threadsCount": "5", "usersCount": "2", "workspacesCount": "1", "memoriesCount": "9"}
	for missing := range all {
		var parts []string
		for key, value := range all {
			if key == missing {
				value = "null"
			}
			parts = append(parts, fmt.Sprintf("%q:%s", key, value))
		}
		out := "{" + strings.Join(parts, ",") + "}"
		if _, err := parseRestoreCounts([]byte(out)); err == nil || !strings.Contains(err.Error(), missing) {
			t.Errorf("%s: err = %v, want one naming %s", out, err, missing)
		}
	}
}

func TestRestoreTestFailsWithoutMemoriesTable(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261205-021500-scheduled.dump")
	h.restorer.counts.MemoriesCount = nil
	test, err := h.m.RunRestoreTest(context.Background(), "")
	if err == nil || test.Status != store.StatusFailed || !strings.Contains(test.Error, "memoriesCount") {
		t.Fatalf("test %+v err %v", test, err)
	}
}

func TestStartRestoreTestRunsInBackground(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-manual.dump")
	h.restorer.started, h.restorer.release = make(chan struct{}), make(chan struct{})
	ctx := context.Background()

	test, err := h.m.StartRestoreTest(ctx, "")
	if err != nil || test.Status != store.StatusRunning || test.BackupSource != "ponder_chat-20261206-021500-manual.dump" {
		t.Fatalf("test %+v err %v", test, err)
	}
	<-h.restorer.started
	if _, err := h.m.StartRestoreTest(ctx, ""); !errors.Is(err, ErrRestoreBusy) {
		t.Fatalf("second start err = %v", err)
	}
	close(h.restorer.release)
	// RunRestoreTest is refused until the background test is done.
	for {
		if _, err := h.m.RunRestoreTest(ctx, ""); !errors.Is(err, ErrRestoreBusy) {
			break
		}
		time.Sleep(time.Millisecond)
	}
	tests, _ := h.st.ListRestoreTests(ctx, 10)
	if len(tests) != 2 || tests[1].ID != test.ID || tests[1].Status != store.StatusOK || *tests[1].ThreadsCount != 42 {
		t.Fatalf("stored %+v", tests)
	}
}

func TestStartRestoreTestRefusesBadSource(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T03:00:00Z"), nil)
	for _, source := range []string{"../../etc/passwd", "ponder_chat-20261201-021500-scheduled.dump", "ponder_chat-20261201-021500-scheduled.dump.age"} {
		if _, err := h.m.StartRestoreTest(context.Background(), source); !errors.Is(err, ErrInvalidSource) {
			t.Errorf("%q err = %v", source, err)
		}
	}
	// The lock was released after each refusal.
	writeDumps(t, h.dir, "ponder_chat-20261206-021500-manual.dump")
	if _, err := h.m.RunRestoreTest(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
}
