package logs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

// The test binary stands in for journalctl: TestHelperProcess prints what
// HELPER_MODE asks for.
func TestHelperProcess(t *testing.T) {
	if os.Getenv("GO_WANT_HELPER_PROCESS") != "1" {
		return
	}
	switch os.Getenv("HELPER_MODE") {
	case "entries":
		fmt.Println(`{"__REALTIME_TIMESTAMP":"1765075500000000","_PID":"4242","PRIORITY":"6","MESSAGE":"server listening on 127.0.0.1:3500","_SYSTEMD_UNIT":"ponder-chat.service"}`)
		fmt.Println(`not json`)
		fmt.Println(`{"__REALTIME_TIMESTAMP":"1765075501000000","PRIORITY":"3","MESSAGE":[104,105,255]}`)
	case "follow":
		fmt.Println(`{"__REALTIME_TIMESTAMP":"1765075500000000","PRIORITY":"6","MESSAGE":"first"}`)
		os.Stdout.Sync()
		time.Sleep(time.Hour)
	case "fail":
		fmt.Fprintln(os.Stderr, "Failed to add filter for units: No data available")
		os.Exit(1)
	}
	os.Exit(0)
}

type recorder struct {
	mu   sync.Mutex
	cmds []*exec.Cmd
	args [][]string
}

func (r *recorder) factory(mode string) CommandFactory {
	return func(ctx context.Context, name string, args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestHelperProcess$")
		cmd.Env = append(os.Environ(), "GO_WANT_HELPER_PROCESS=1", "HELPER_MODE="+mode)
		r.mu.Lock()
		r.cmds = append(r.cmds, cmd)
		r.args = append(r.args, append([]string{name}, args...))
		r.mu.Unlock()
		return cmd
	}
}

func collect(t *testing.T, ch <-chan LogEntry) []LogEntry {
	t.Helper()
	var entries []LogEntry
	timeout := time.After(10 * time.Second)
	for {
		select {
		case e, ok := <-ch:
			if !ok {
				return entries
			}
			entries = append(entries, e)
		case <-timeout:
			t.Fatal("channel did not close")
		}
	}
}

func TestStreamParsesEntries(t *testing.T) {
	rec := &recorder{}
	ch, err := (&Streamer{Command: rec.factory("entries")}).Stream(context.Background(), StreamOptions{Unit: "ponder-chat", Lines: 50})
	if err != nil {
		t.Fatal(err)
	}
	entries := collect(t, ch)
	if len(entries) != 2 {
		t.Fatalf("entries = %+v", entries)
	}
	want0 := LogEntry{
		Timestamp: time.UnixMicro(1765075500000000).UTC(), Unit: "ponder-chat.service",
		Priority: 6, Message: "server listening on 127.0.0.1:3500", PID: 4242,
	}
	if entries[0] != want0 {
		t.Errorf("entry 0 = %+v\nwant %+v", entries[0], want0)
	}
	if entries[1].Message != "hi�" || entries[1].Priority != 3 || entries[1].Unit != "ponder-chat.service" {
		t.Errorf("entry 1 = %+v", entries[1])
	}
	if got := strings.Join(rec.args[0], " "); got != "journalctl -u ponder-chat -n 50 -o json --no-pager" {
		t.Errorf("command = %q", got)
	}
}

func TestArgs(t *testing.T) {
	for _, tc := range []struct {
		opts StreamOptions
		want string
	}{
		{StreamOptions{Unit: "caddy"}, "-u caddy -n 100 -o json --no-pager"},
		{StreamOptions{Unit: "ponder-ops", Lines: 10, Priority: "err", Follow: true}, "-u ponder-ops -n 10 -o json --no-pager -p err -f"},
		{StreamOptions{Unit: "ponder-chat", Lines: 999999, Priority: "4"}, "-u ponder-chat -n 5000 -o json --no-pager -p 4"},
		{StreamOptions{Unit: "postgresql"}, "-u postgresql -u postgresql@* -n 100 -o json --no-pager"},
	} {
		args, err := Args(tc.opts)
		if err != nil {
			t.Errorf("%+v: %v", tc.opts, err)
			continue
		}
		if got := strings.Join(args, " "); got != tc.want {
			t.Errorf("%+v = %q, want %q", tc.opts, got, tc.want)
		}
	}
}

func TestUnitAllowlist(t *testing.T) {
	rec := &recorder{}
	s := &Streamer{Command: rec.factory("entries")}
	for _, unit := range []string{"", "sshd", "ponder-chat.service", "ponder-chat; rm -rf /", "-f", "../caddy", "*", "CADDY"} {
		if _, err := s.Stream(context.Background(), StreamOptions{Unit: unit}); !errors.Is(err, ErrInvalidUnit) {
			t.Errorf("unit %q: err = %v, want ErrInvalidUnit", unit, err)
		}
	}
	if len(rec.cmds) != 0 {
		t.Errorf("journalctl started for a refused unit")
	}
	for _, unit := range AllowedUnits {
		if _, err := Args(StreamOptions{Unit: unit}); err != nil {
			t.Errorf("unit %q refused: %v", unit, err)
		}
	}
}

func TestPriorityValidation(t *testing.T) {
	for _, p := range []string{"", "0", "7", "emerg", "err", "warning", "debug"} {
		if err := ValidatePriority(p); err != nil {
			t.Errorf("%q: %v", p, err)
		}
	}
	for _, p := range []string{"8", "-1", "07", "error", "warn", "0..3", "err --since=yesterday", "INFO"} {
		if err := ValidatePriority(p); !errors.Is(err, ErrInvalidPriority) {
			t.Errorf("%q: err = %v, want ErrInvalidPriority", p, err)
		}
	}
	if _, err := Stream(context.Background(), StreamOptions{Unit: "caddy", Priority: "loud"}); !errors.Is(err, ErrInvalidPriority) {
		t.Errorf("Stream with a bad priority: %v", err)
	}
}

func TestCancellationKillsJournalctl(t *testing.T) {
	rec := &recorder{}
	ctx, cancel := context.WithCancel(context.Background())
	ch, err := (&Streamer{Command: rec.factory("follow")}).Stream(ctx, StreamOptions{Unit: "caddy", Follow: true})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case e := <-ch:
		if e.Message != "first" {
			t.Errorf("first entry = %+v", e)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no entry while following")
	}
	if got := rec.args[0][len(rec.args[0])-1]; got != "-f" {
		t.Errorf("follow without -f: %v", rec.args[0])
	}
	cancel()
	if rest := collect(t, ch); len(rest) != 0 {
		t.Errorf("entries after cancel: %+v", rest)
	}
	cmd := rec.cmds[0]
	if cmd.ProcessState == nil {
		t.Fatal("journalctl was not waited for")
	}
	if cmd.ProcessState.Success() {
		t.Error("journalctl exited cleanly; want killed")
	}
}

func TestCancellationWhileConsumerIsGone(t *testing.T) {
	rec := &recorder{}
	ctx, cancel := context.WithCancel(context.Background())
	ch, err := (&Streamer{Command: rec.factory("follow")}).Stream(ctx, StreamOptions{Unit: "caddy", Follow: true})
	if err != nil {
		t.Fatal(err)
	}
	// Nobody reads; cancelling must still end the goroutine and journalctl.
	time.Sleep(50 * time.Millisecond)
	cancel()
	collect(t, ch)
	if rec.cmds[0].ProcessState == nil {
		t.Error("journalctl not reaped")
	}
}

func TestJournalctlFailureIsReported(t *testing.T) {
	rec := &recorder{}
	ch, err := (&Streamer{Command: rec.factory("fail")}).Stream(context.Background(), StreamOptions{Unit: "postgresql"})
	if err != nil {
		t.Fatal(err)
	}
	entries := collect(t, ch)
	if len(entries) != 1 || entries[0].Unit != "journalctl" || entries[0].Priority != 3 ||
		entries[0].Message != "Failed to add filter for units: No data available" {
		t.Errorf("entries = %+v", entries)
	}
}

func TestStartFailure(t *testing.T) {
	s := &Streamer{Command: func(ctx context.Context, _ string, args ...string) *exec.Cmd {
		return exec.CommandContext(ctx, "/nonexistent/journalctl", args...)
	}}
	if _, err := s.Stream(context.Background(), StreamOptions{Unit: "caddy"}); err == nil {
		t.Error("no error when journalctl cannot start")
	}
}

func TestParseEntry(t *testing.T) {
	e, err := ParseEntry([]byte(`{"__REALTIME_TIMESTAMP":"1765075500123456","_PID":"7","PRIORITY":"4","MESSAGE":"disk warning","_SYSTEMD_UNIT":"caddy.service","OTHER":"x"}`))
	if err != nil {
		t.Fatal(err)
	}
	if e.Timestamp != time.UnixMicro(1765075500123456).UTC() || e.PID != 7 || e.Priority != 4 || e.Message != "disk warning" || e.Unit != "caddy.service" {
		t.Errorf("entry = %+v", e)
	}
	// Missing fields, null message, repeated field.
	e, err = ParseEntry([]byte(`{"MESSAGE":null}`))
	if err != nil || e.Priority != 6 || e.Message != "" || e.PID != 0 || !e.Timestamp.IsZero() {
		t.Errorf("sparse entry = %+v, %v", e, err)
	}
	e, err = ParseEntry([]byte(`{"MESSAGE":["one","two"]}`))
	if err != nil || e.Message != "one\ntwo" {
		t.Errorf("repeated field = %+v, %v", e, err)
	}
	for _, bad := range []string{`not json`, `{"__REALTIME_TIMESTAMP":"soon"}`, `{"MESSAGE":{}}`} {
		if _, err := ParseEntry([]byte(bad)); err == nil {
			t.Errorf("%s: no error", bad)
		}
	}
}
