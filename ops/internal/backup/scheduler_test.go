package backup

import (
	"context"
	"testing"
	"time"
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
