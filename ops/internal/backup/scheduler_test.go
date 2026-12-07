package backup

import (
	"bytes"
	"context"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

func TestNextRun(t *testing.T) {
	cases := []struct{ now, want string }{
		{"2026-12-08T01:00:00Z", "2026-12-08T02:15:00Z"},
		{"2026-12-08T02:15:00Z", "2026-12-09T02:15:00Z"},
		{"2026-12-08T23:59:00Z", "2026-12-09T02:15:00Z"},
		{"2026-12-31T03:00:00Z", "2027-01-01T02:15:00Z"},
	}
	for _, c := range cases {
		got, err := nextRun(utc(c.now), "02:15")
		if err != nil || !got.Equal(utc(c.want)) {
			t.Errorf("nextRun(%s) = %v, %v; want %s", c.now, got, err, c.want)
		}
	}
	// Non-UTC clocks still schedule in UTC.
	ist := time.FixedZone("IST", 5*3600+1800)
	got, _ := nextRun(time.Date(2026, 12, 8, 8, 0, 0, 0, ist), "02:15")
	if !got.Equal(utc("2026-12-09T02:15:00Z")) {
		t.Errorf("IST nextRun = %v", got)
	}
	if _, err := nextRun(utc("2026-12-08T01:00:00Z"), "2am"); err == nil {
		t.Error("accepted bad schedule")
	}
}

func TestScheduledRunTestsRestoreOnlyOnItsWeekday(t *testing.T) {
	sunday := newHarness(t, utc("2026-12-06T02:15:00Z"), nil)
	sunday.m.runScheduled(context.Background())
	if len(sunday.restorer.paths) != 1 || sunday.restorer.paths[0] != sunday.dir+"/ponder_chat-20261206-021500-scheduled.dump" {
		t.Fatalf("sunday restored %v", sunday.restorer.paths)
	}

	tuesday := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	tuesday.m.runScheduled(context.Background())
	if len(tuesday.restorer.paths) != 0 {
		t.Fatalf("tuesday restored %v", tuesday.restorer.paths)
	}

	failed := newHarness(t, utc("2026-12-06T02:15:00Z"), func(o *Options) { o.Backup.AgeRecipients = nil })
	failed.m.runScheduled(context.Background())
	if len(failed.restorer.paths) != 0 {
		t.Fatalf("restore ran after a failed backup: %v", failed.restorer.paths)
	}
}

// With backup.encrypt_local only the .age file is kept, and the age private key
// is not on the server. The weekly restore test then runs on the plain dump of
// the same run, before that plain file is removed.
func TestScheduledRestoreTestWithEncryptLocal(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T02:15:00Z"), func(o *Options) { o.Backup.EncryptLocal = true })
	h.m.runScheduled(context.Background())
	ctx := context.Background()

	runs, err := h.st.ListBackupRuns(ctx, 10)
	if err != nil || len(runs) != 1 {
		t.Fatalf("runs %v err %v", runs, err)
	}
	run := runs[0]
	const name = "ponder_chat-20261206-021500-scheduled.dump"
	if run.Status != store.StatusOK || run.LocalPath != filepath.Join(h.dir, name+".age") {
		t.Fatalf("backup run %+v", run)
	}
	if want := []string{"daily/acme/" + name + ".age", "weekly/acme/" + name + ".age"}; !reflect.DeepEqual(run.S3Keys, want) {
		t.Errorf("s3 keys %v, want %v", run.S3Keys, want)
	}
	if got := h.decrypt(t, h.s3.objects["daily/acme/"+name+".age"].data); !bytes.Equal(got, dumpBytes) {
		t.Errorf("the off-site copy does not decrypt to the dump")
	}

	if len(h.restorer.paths) != 1 || strings.HasSuffix(h.restorer.paths[0], ".age") || filepath.Dir(h.restorer.paths[0]) != h.dir {
		t.Fatalf("restored %v, want one plain file in %s", h.restorer.paths, h.dir)
	}
	if !bytes.Equal(h.restorer.contents[0], dumpBytes) {
		t.Errorf("the restore test did not get the plain dump")
	}
	tests, err := h.st.ListRestoreTests(ctx, 10)
	if err != nil || len(tests) != 1 || tests[0].Status != store.StatusOK || tests[0].BackupSource != name+".age" || *tests[0].MemoriesCount != 11 {
		t.Fatalf("restore tests %+v err %v", tests, err)
	}
	// Only ciphertext stays on disk.
	if got := dirNames(t, h.dir); !reflect.DeepEqual(got, []string{name + ".age"}) {
		t.Errorf("local files %v, want only the .age dump", got)
	}
}

func TestScheduledBackupWithEncryptLocalKeepsNoPlainDumpOffItsWeekday(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) { o.Backup.EncryptLocal = true })
	h.m.runScheduled(context.Background())
	if len(h.restorer.paths) != 0 {
		t.Fatalf("restored %v on a tuesday", h.restorer.paths)
	}
	if got := dirNames(t, h.dir); !reflect.DeepEqual(got, []string{"ponder_chat-20261208-021500-scheduled.dump.age"}) {
		t.Errorf("local files %v", got)
	}
}

// The restore test on the plain dump fails like any other, and the plain file
// still goes.
func TestScheduledRestoreTestWithEncryptLocalRecordsAFailure(t *testing.T) {
	h := newHarness(t, utc("2026-12-06T02:15:00Z"), func(o *Options) { o.Backup.EncryptLocal = true })
	h.restorer.counts.MemoriesCount = nil
	h.m.runScheduled(context.Background())
	tests, _ := h.st.ListRestoreTests(context.Background(), 10)
	if len(tests) != 1 || tests[0].Status != store.StatusFailed {
		t.Fatalf("restore tests %+v", tests)
	}
	if got := dirNames(t, h.dir); len(got) != 1 || !strings.HasSuffix(got[0], ".age") {
		t.Errorf("local files %v", got)
	}
}

func TestTiersAreTheConfigTiers(t *testing.T) {
	if !reflect.DeepEqual(Tiers, config.AllBackupTiers()) {
		t.Errorf("backup.Tiers = %v, config.AllBackupTiers() = %v", Tiers, config.AllBackupTiers())
	}
	if got := TiersFor(store.TriggerScheduled, utc("2027-01-01T02:15:00Z"), true); !reflect.DeepEqual(got, []string{config.TierDaily, config.TierMonthly, config.TierYearly}) {
		t.Errorf("TiersFor new year = %v", got)
	}
}
