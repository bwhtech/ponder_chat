package backup

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

func TestRunEncryptsUploadsAndDecryptsBack(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:07Z"), nil)
	run, err := h.m.Run(context.Background(), store.TriggerManual, "v1.2.3")
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	if run.Status != store.StatusOK || run.FinishedAt == nil {
		t.Fatalf("run = %+v", run)
	}
	key := "manual/acme/ponder_chat-20261208-021507-manual.dump.age"
	if !reflect.DeepEqual(run.S3Keys, []string{key}) || !reflect.DeepEqual(run.Tiers, []string{config.TierManual}) {
		t.Fatalf("keys %v tiers %v", run.S3Keys, run.Tiers)
	}
	obj := h.s3.objects[key]
	if bytes.Contains(obj.data, []byte("PGDMP")) {
		t.Fatal("uploaded object holds plaintext")
	}
	if got := h.decrypt(t, obj.data); !bytes.Equal(got, dumpBytes) {
		t.Fatalf("decrypted %q, want %q", got, dumpBytes)
	}
	sum := sha256.Sum256(obj.data)
	if run.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("sha256 %s does not match the uploaded object", run.SHA256)
	}
	if *run.UnencryptedBytes != int64(len(dumpBytes)) || *run.EncryptedBytes != int64(len(obj.data)) {
		t.Fatalf("sizes %d/%d", *run.UnencryptedBytes, *run.EncryptedBytes)
	}
	want := map[string]string{
		"instance": "acme", "trigger": "manual", "release": "v1.2.3", "pg_version": "16.4",
		"unencrypted_bytes": strconv.Itoa(len(dumpBytes)), "encrypted_bytes": strconv.Itoa(len(obj.data)),
		"sha256": run.SHA256, "threads_count": "42",
	}
	if !reflect.DeepEqual(obj.meta, want) {
		t.Fatalf("meta = %v\nwant %v", obj.meta, want)
	}
	// The plain dump stays local; no temp files are left behind.
	if names := dirNames(t, h.dir); !reflect.DeepEqual(names, []string{"ponder_chat-20261208-021507-manual.dump"}) {
		t.Fatalf("local dir = %v", names)
	}
	stored, err := h.st.GetBackupRun(context.Background(), run.ID)
	if err != nil || stored.Status != store.StatusOK || stored.SHA256 != run.SHA256 || stored.LocalPath != run.LocalPath {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
}

func TestRunRefusesPlainOffsiteUpload(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) { o.Backup.AgeRecipients = nil })
	run, err := h.m.Run(context.Background(), store.TriggerScheduled, "")
	if err == nil || !strings.Contains(err.Error(), "refusing to upload an unencrypted backup") {
		t.Fatalf("err = %v", err)
	}
	if len(h.s3.puts) != 0 || len(h.s3.keys()) != 0 {
		t.Fatalf("uploaded %v", h.s3.keys())
	}
	if run.Status != store.StatusFailed || run.EncryptedBytes != nil {
		t.Fatalf("run = %+v", run)
	}
	// The local dump is still kept: it never leaves the server.
	if _, err := os.Stat(run.LocalPath); err != nil {
		t.Fatalf("local dump: %v", err)
	}
	stored, _ := h.st.GetBackupRun(context.Background(), run.ID)
	if stored.Status != store.StatusFailed || !strings.Contains(stored.Error, "age_recipients") {
		t.Fatalf("stored = %+v", stored)
	}
}

func TestRunWithoutS3KeepsLocalOnly(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) { o.S3 = nil; o.Backup.AgeRecipients = nil })
	run, err := h.m.Run(context.Background(), store.TriggerScheduled, "")
	if err != nil || run.Status != store.StatusOK || len(run.S3Keys) != 0 {
		t.Fatalf("run = %+v, %v", run, err)
	}
}

func TestTiersFor(t *testing.T) {
	cases := []struct {
		name, at, trigger string
		yearly            bool
		want              []string
	}{
		{"weekday", "2026-12-08T02:15:00Z", "scheduled", false, []string{"daily"}},
		{"sunday", "2026-12-06T02:15:00Z", "scheduled", false, []string{"daily", "weekly"}},
		{"first of month", "2026-12-01T02:15:00Z", "scheduled", false, []string{"daily", "monthly"}},
		{"sunday and first", "2026-11-01T02:15:00Z", "scheduled", false, []string{"daily", "weekly", "monthly"}},
		{"jan 1 yearly on", "2027-01-01T02:15:00Z", "scheduled", true, []string{"daily", "monthly", "yearly"}},
		{"jan 1 yearly off", "2027-01-01T02:15:00Z", "scheduled", false, []string{"daily", "monthly"}},
		{"jan 1 sunday yearly", "2023-01-01T02:15:00Z", "scheduled", true, []string{"daily", "weekly", "monthly", "yearly"}},
		{"manual on sunday first", "2026-11-01T02:15:00Z", "manual", true, []string{"manual"}},
		{"pre-update on jan 1", "2027-01-01T02:15:00Z", "pre-update", true, []string{"manual"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := TiersFor(c.trigger, utc(c.at), c.yearly); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %v, want %v", got, c.want)
			}
		})
	}
}

func TestRunPromotesWithServerSideCopy(t *testing.T) {
	h := newHarness(t, utc("2026-11-01T02:15:00Z"), nil)
	run, err := h.m.Run(context.Background(), store.TriggerScheduled, "")
	if err != nil {
		t.Fatal(err)
	}
	name := "ponder_chat-20261101-021500-scheduled.dump.age"
	want := []string{"daily/acme/" + name, "weekly/acme/" + name, "monthly/acme/" + name}
	if !reflect.DeepEqual(run.S3Keys, want) || !reflect.DeepEqual(run.Tiers, []string{"daily", "weekly", "monthly"}) {
		t.Fatalf("keys %v tiers %v", run.S3Keys, run.Tiers)
	}
	if !reflect.DeepEqual(h.s3.puts, want[:1]) || !reflect.DeepEqual(h.s3.copies, want[1:]) {
		t.Fatalf("puts %v copies %v", h.s3.puts, h.s3.copies)
	}
	if run.ReleaseVersion != "v9.9.9" {
		t.Fatalf("release from metadata provider = %q", run.ReleaseVersion)
	}
}

func TestRunFallsBackToPutWhenCopyFails(t *testing.T) {
	h := newHarness(t, utc("2027-01-01T02:15:00Z"), func(o *Options) { o.Backup.YearlyEnabled = true })
	h.s3.copyErr = errors.New("NotImplemented: CopyObject")
	run, err := h.m.Run(context.Background(), store.TriggerScheduled, "")
	if err != nil {
		t.Fatal(err)
	}
	name := "ponder_chat-20270101-021500-scheduled.dump.age"
	want := []string{"daily/acme/" + name, "monthly/acme/" + name, "yearly/acme/" + name}
	if !reflect.DeepEqual(h.s3.puts, want) || !reflect.DeepEqual(run.S3Keys, want) {
		t.Fatalf("puts %v keys %v", h.s3.puts, run.S3Keys)
	}
	first := h.s3.objects[want[0]]
	for _, k := range want[1:] {
		obj := h.s3.objects[k]
		if !bytes.Equal(obj.data, first.data) || !reflect.DeepEqual(obj.meta, first.meta) {
			t.Fatalf("%s differs from the daily object", k)
		}
	}
}

func TestPresignDownload(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	ctx := context.Background()
	good := "weekly/acme/ponder_chat-20261206-021500-scheduled.dump.age"
	url, expires, err := h.m.PresignDownload(ctx, good)
	if err != nil || !strings.Contains(url, good) || !expires.Equal(h.now.Add(PresignTTL)) {
		t.Fatalf("url %q expires %v err %v", url, expires, err)
	}
	for _, key := range []string{
		"weekly/other/ponder_chat-20261206-021500-scheduled.dump.age",
		"secrets/acme/ponder_chat-20261206-021500-scheduled.dump.age",
		"daily/acme/../../etc/passwd",
		"daily/acme/nested/ponder_chat-20261206-021500-scheduled.dump.age",
		"daily/acme/ponder_chat-20261206-021500-scheduled.dump",
		"daily/acme/notes.txt",
		"acme/ponder_chat-20261206-021500-scheduled.dump.age",
		"",
	} {
		if _, _, err := h.m.PresignDownload(ctx, key); err == nil {
			t.Errorf("presigned %q", key)
		}
	}
	if len(h.s3.presigns) != 1 {
		t.Fatalf("presigned %v", h.s3.presigns)
	}
}

func TestLocalRetentionPrunesOnlyOldDumps(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) { o.Backup.LocalKeep = 3 })
	if err := os.MkdirAll(h.dir, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{
		"ponder_chat-20261201-0215.dump", // legacy backup.sh name
		"ponder_chat-20261205-021500-scheduled.dump",
		"ponder_chat-20261206-021500-scheduled.dump.age",
		"ponder_chat-20261207-021500-manual.dump",
		"last-backup",
		"notes.txt",
		"ponder_chat-old.dump",
	} {
		if err := os.WriteFile(filepath.Join(h.dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := h.m.Run(context.Background(), store.TriggerManual, ""); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"last-backup", "notes.txt", "ponder_chat-20261206-021500-scheduled.dump.age",
		"ponder_chat-20261207-021500-manual.dump", "ponder_chat-20261208-021500-manual.dump", "ponder_chat-old.dump",
	}
	if got := dirNames(t, h.dir); !reflect.DeepEqual(got, want) {
		t.Fatalf("local dir = %v\nwant %v", got, want)
	}
}

func TestEncryptLocalKeepsOnlyCiphertext(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) { o.Backup.EncryptLocal = true })
	run, err := h.m.Run(context.Background(), store.TriggerManual, "")
	if err != nil {
		t.Fatal(err)
	}
	if names := dirNames(t, h.dir); !reflect.DeepEqual(names, []string{"ponder_chat-20261208-021500-manual.dump.age"}) {
		t.Fatalf("local dir = %v", names)
	}
	local, err := os.ReadFile(run.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := h.decrypt(t, local); !bytes.Equal(got, dumpBytes) {
		t.Fatal("local .age does not decrypt to the dump")
	}
	if !bytes.Equal(local, h.s3.objects[run.S3Keys[0]].data) {
		t.Fatal("uploaded object differs from the local .age")
	}
}

func TestEncryptLocalWithoutRecipientsFailsBeforeDumping(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) {
		o.Backup.EncryptLocal, o.Backup.AgeRecipients, o.S3 = true, nil, nil
	})
	run, err := h.m.Run(context.Background(), store.TriggerManual, "")
	if err == nil || run.Status != store.StatusFailed || h.dumper.calls != 0 {
		t.Fatalf("run %+v err %v calls %d", run, err, h.dumper.calls)
	}
}

func TestStartRunReturnsBusyWhileRunning(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	h.dumper.release, h.dumper.started = make(chan struct{}), make(chan struct{})
	ctx := context.Background()
	first, err := h.m.StartRun(ctx, store.TriggerManual, "")
	if err != nil || first.Status != store.StatusRunning {
		t.Fatalf("first %+v err %v", first, err)
	}
	<-h.dumper.started
	if _, err := h.m.StartRun(ctx, store.TriggerManual, ""); !errors.Is(err, ErrBusy) {
		t.Fatalf("second start err = %v", err)
	}
	close(h.dumper.release)
	// Run waits for the background backup, then makes its own.
	if _, err := h.m.Run(ctx, store.TriggerManual, ""); err != nil {
		t.Fatal(err)
	}
	stored, _ := h.st.GetBackupRun(ctx, first.ID)
	if stored.Status != store.StatusOK {
		t.Fatalf("background run = %+v", stored)
	}
}

func TestRunRejectsUnknownTrigger(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	if _, err := h.m.Run(context.Background(), "nightly", ""); err == nil {
		t.Fatal("accepted unknown trigger")
	}
}

func TestRunRecordsDumpFailure(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	h.dumper.dumpErr = errors.New("connection refused")
	run, err := h.m.Run(context.Background(), store.TriggerManual, "")
	if err == nil || run.Status != store.StatusFailed || len(h.s3.puts) != 0 {
		t.Fatalf("run %+v err %v", run, err)
	}
	if names := dirNames(t, h.dir); len(names) != 0 {
		t.Fatalf("left files %v", names)
	}
}

func TestOnResultReportsEveryRun(t *testing.T) {
	type result struct {
		status string
		err    error
	}
	var got []result
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), func(o *Options) {
		o.OnResult = func(_ context.Context, run store.BackupRun, err error) {
			got = append(got, result{run.Status, err})
		}
	})
	ctx := context.Background()
	if _, err := h.m.Run(ctx, store.TriggerManual, ""); err != nil {
		t.Fatal(err)
	}
	h.dumper.dumpErr = errors.New("pg_dump: connection refused")
	if _, err := h.m.Run(ctx, store.TriggerManual, ""); err == nil {
		t.Fatal("failed dump reported ok")
	}
	if len(got) != 2 || got[0].status != store.StatusOK || got[0].err != nil ||
		got[1].status != store.StatusFailed || got[1].err == nil {
		t.Fatalf("OnResult calls = %+v", got)
	}
}

func TestPresignDownloadRefusesForeignKeys(t *testing.T) {
	h := newHarness(t, utc("2026-12-08T02:15:00Z"), nil)
	if _, _, err := h.m.PresignDownload(context.Background(), "daily/other/ponder_chat-20261206-021500-scheduled.dump.age"); !errors.Is(err, ErrForeignKey) {
		t.Fatalf("err = %v", err)
	}
}
