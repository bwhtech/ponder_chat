// Package logs streams journald entries of a few allowlisted units through
// journalctl -o json, for GET /api/logs/stream.
package logs

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
)

// AllowedUnits are the only units whose logs may be read.
var AllowedUnits = []string{"ponder-chat", "ponder-ops", "caddy", "postgresql"}

var (
	// ErrInvalidUnit is returned for a unit outside AllowedUnits.
	ErrInvalidUnit = errors.New("logs: unit not allowed")
	// ErrInvalidPriority is returned for a priority journalctl -p would not take.
	ErrInvalidPriority = errors.New("logs: invalid priority")
)

// Line limits.
const (
	DefaultLines = 100
	MaxLines     = 5000
)

var priorityNames = []string{"emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"}

// LogEntry is one journal entry, the "log" SSE event's data.
type LogEntry struct {
	Timestamp time.Time `json:"timestamp"`
	Unit      string    `json:"unit"`
	// Priority is syslog's 0 (emerg) .. 7 (debug); 6 (info) when unset.
	Priority int    `json:"priority"`
	Message  string `json:"message"`
	PID      int    `json:"pid,omitempty"`
}

// StreamOptions choose what to stream.
type StreamOptions struct {
	// Unit is one of AllowedUnits.
	Unit string
	// Lines is how many past entries to start with: 0 is DefaultLines, and
	// more than MaxLines is MaxLines.
	Lines int
	// Priority, when set, keeps entries at this priority or more urgent:
	// 0-7 or a name (emerg, alert, crit, err, warning, notice, info, debug).
	Priority string
	// Follow keeps streaming new entries until the context ends.
	Follow bool
}

// CommandFactory makes the journalctl command. exec.CommandContext is one.
type CommandFactory func(ctx context.Context, name string, args ...string) *exec.Cmd

// Streamer runs journalctl. The zero value runs the real one.
type Streamer struct {
	// Command defaults to exec.CommandContext.
	Command CommandFactory
}

// Stream streams with the default Streamer.
func Stream(ctx context.Context, opts StreamOptions) (<-chan LogEntry, error) {
	return (&Streamer{}).Stream(ctx, opts)
}

// ValidatePriority reports whether p is empty, 0-7 or a priority name.
func ValidatePriority(p string) error {
	if p == "" || slices.Contains(priorityNames, p) {
		return nil
	}
	if n, err := strconv.Atoi(p); err == nil && n >= 0 && n <= 7 && len(p) == 1 {
		return nil
	}
	return fmt.Errorf("%w: %q", ErrInvalidPriority, p)
}

// Args are journalctl's arguments for opts.
func Args(opts StreamOptions) ([]string, error) {
	if !slices.Contains(AllowedUnits, opts.Unit) {
		return nil, fmt.Errorf("%w: %q", ErrInvalidUnit, opts.Unit)
	}
	if err := ValidatePriority(opts.Priority); err != nil {
		return nil, err
	}
	lines := opts.Lines
	switch {
	case lines <= 0:
		lines = DefaultLines
	case lines > MaxLines:
		lines = MaxLines
	}
	args := []string{"-u", opts.Unit}
	if opts.Unit == "postgresql" {
		// postgresql.service is a wrapper: the server logs as postgresql@<version>-main.
		args = append(args, "-u", "postgresql@*")
	}
	args = append(args, "-n", strconv.Itoa(lines), "-o", "json", "--no-pager")
	if opts.Priority != "" {
		args = append(args, "-p", opts.Priority)
	}
	if opts.Follow {
		args = append(args, "-f")
	}
	return args, nil
}

// Stream starts journalctl and sends its entries on the channel, which closes
// when journalctl ends or ctx is done. Cancelling ctx kills journalctl; the
// caller must cancel ctx or drain the channel. When journalctl fails, a last
// entry with unit "journalctl" says why.
func (s *Streamer) Stream(ctx context.Context, opts StreamOptions) (<-chan LogEntry, error) {
	args, err := Args(opts)
	if err != nil {
		return nil, err
	}
	command := s.Command
	if command == nil {
		command = exec.CommandContext
	}
	cmd := command(ctx, "journalctl", args...)
	cmd.WaitDelay = 2 * time.Second
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("logs: %w", err)
	}
	var stderr limitedBuffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("logs: start journalctl: %w", err)
	}

	out := make(chan LogEntry, 64)
	go func() {
		defer close(out)
		readErr := pump(ctx, stdout, opts.Unit, out)
		if readErr != nil {
			// Stop journalctl when we stop reading it (ctx done), so Wait returns.
			_ = cmd.Process.Kill()
			_, _ = io.Copy(io.Discard, stdout)
		}
		waitErr := cmd.Wait()
		if ctx.Err() != nil || waitErr == nil {
			return
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = waitErr.Error()
		}
		select {
		case out <- LogEntry{Timestamp: time.Now().UTC(), Unit: "journalctl", Priority: 3, Message: msg}:
		case <-ctx.Done():
		}
	}()
	return out, nil
}

// pump sends every parsable line until EOF (nil) or ctx is done (its error).
func pump(ctx context.Context, r io.Reader, unit string, out chan<- LogEntry) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)
	for scanner.Scan() {
		entry, err := ParseEntry(scanner.Bytes())
		if err != nil {
			continue
		}
		if entry.Unit == "" {
			entry.Unit = unit + ".service"
		}
		select {
		case out <- entry:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return ctx.Err()
}

// journalField is a journal JSON value: a string, an array of bytes (for
// binary or non-UTF-8 data), or null.
type journalField string

func (f *journalField) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	switch {
	case bytes.Equal(b, []byte("null")):
		*f = ""
		return nil
	case len(b) > 0 && b[0] == '[':
		// A binary or non-UTF-8 value is an array of byte numbers.
		var ints []uint8
		if err := json.Unmarshal(b, &ints); err == nil {
			*f = journalField(strings.ToValidUTF8(string(ints), "�"))
			return nil
		}
		// A field repeated in one entry is an array of its values.
		var parts []journalField
		if err := json.Unmarshal(b, &parts); err != nil {
			return err
		}
		strs := make([]string, len(parts))
		for i, p := range parts {
			strs[i] = string(p)
		}
		*f = journalField(strings.Join(strs, "\n"))
		return nil
	default:
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		*f = journalField(s)
		return nil
	}
}

type journalEntry struct {
	Realtime journalField `json:"__REALTIME_TIMESTAMP"`
	PID      journalField `json:"_PID"`
	Priority journalField `json:"PRIORITY"`
	Message  journalField `json:"MESSAGE"`
	Unit     journalField `json:"_SYSTEMD_UNIT"`
}

// ParseEntry turns one line of journalctl -o json into a LogEntry.
func ParseEntry(line []byte) (LogEntry, error) {
	var raw journalEntry
	if err := json.Unmarshal(line, &raw); err != nil {
		return LogEntry{}, fmt.Errorf("logs: parse entry: %w", err)
	}
	entry := LogEntry{Unit: string(raw.Unit), Message: string(raw.Message), Priority: 6}
	if raw.Realtime != "" {
		us, err := strconv.ParseInt(string(raw.Realtime), 10, 64)
		if err != nil {
			return LogEntry{}, fmt.Errorf("logs: __REALTIME_TIMESTAMP: %w", err)
		}
		entry.Timestamp = time.UnixMicro(us).UTC()
	}
	if p, err := strconv.Atoi(string(raw.Priority)); err == nil && p >= 0 && p <= 7 {
		entry.Priority = p
	}
	if pid, err := strconv.Atoi(string(raw.PID)); err == nil {
		entry.PID = pid
	}
	return entry, nil
}

// limitedBuffer keeps the first 4 KiB written to it.
type limitedBuffer struct{ bytes.Buffer }

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := 4096 - b.Len(); room > 0 {
		b.Buffer.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
