package backup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// ErrRestoreBusy is returned when a restore test is already running.
var ErrRestoreBusy = errors.New("backup: a restore test is already running")

// ErrInvalidSource wraps a restore-test source that is not a plain local
// dump (bad name, missing, or encrypted). Nothing is recorded for it.
var ErrInvalidSource = errors.New("backup: invalid restore-test source")

// RestoreCounts are the row counts of the four core tables in the scratch
// database (docs/ops-console-plan.md, "Restore test"). The helper prints null
// for a table that is missing.
type RestoreCounts struct {
	ThreadsCount    *int64 `json:"threadsCount"`
	UsersCount      *int64 `json:"usersCount"`
	WorkspacesCount *int64 `json:"workspacesCount"`
	MemoriesCount   *int64 `json:"memoriesCount"`
}

// check fails unless all four tables were counted: a dump that lacks one is
// not a backup the app can start from.
func (c RestoreCounts) check() error {
	var missing []string
	for _, field := range []struct {
		name  string
		count *int64
	}{
		{"threadsCount", c.ThreadsCount},
		{"usersCount", c.UsersCount},
		{"workspacesCount", c.WorkspacesCount},
		{"memoriesCount", c.MemoriesCount},
	} {
		if field.count == nil {
			missing = append(missing, field.name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("backup: the restored database has no %s (a core table is missing)", strings.Join(missing, ", "))
	}
	return nil
}

// RestoreHelper restores a dump into the scratch database and counts rows.
type RestoreHelper interface {
	RunRestoreTest(ctx context.Context, dumpPath string) (*RestoreCounts, error)
}

// DefaultHelperPath is the root-owned helper allowed in sudoers.
const DefaultHelperPath = "/usr/local/libexec/ponder-ops-helper"

// SudoRestoreHelper runs `sudo -n ponder-ops-helper restore-test <dump>`.
// The helper only touches ponder_chat_restore_test, never ponder_chat.
type SudoRestoreHelper struct {
	SudoPath   string
	HelperPath string
}

// RunRestoreTest runs the helper and reads the counts from its last JSON line.
func (h SudoRestoreHelper) RunRestoreTest(ctx context.Context, dumpPath string) (*RestoreCounts, error) {
	cmd := exec.CommandContext(ctx, orDefault(h.SudoPath, "sudo"), "-n",
		orDefault(h.HelperPath, DefaultHelperPath), "restore-test", dumpPath)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("backup: restore-test helper: %w: %s", err, truncate(strings.TrimSpace(stderr.String()), 500))
	}
	return parseRestoreCounts(stdout.Bytes())
}

func parseRestoreCounts(out []byte) (*RestoreCounts, error) {
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var counts RestoreCounts
		if err := json.Unmarshal([]byte(line), &counts); err != nil {
			return nil, fmt.Errorf("backup: restore-test helper output: %w", err)
		}
		if err := counts.check(); err != nil {
			return nil, err
		}
		return &counts, nil
	}
	return nil, fmt.Errorf("backup: restore-test helper printed no JSON: %q", truncate(string(out), 200))
}

// RunRestoreTest restores a local dump into the scratch database and
// records the result. An empty source means the newest plain local dump.
func (m *Manager) RunRestoreTest(ctx context.Context, source string) (*store.RestoreTest, error) {
	select {
	case m.restoreMu <- struct{}{}:
	default:
		return nil, ErrRestoreBusy
	}
	defer func() { <-m.restoreMu }()
	test, path, pickErr, err := m.beginRestore(ctx, source)
	if err != nil {
		return nil, err
	}
	return m.executeRestore(ctx, test, path, pickErr)
}

// restoreTestFile tests a plain dump that this process made (the scheduled
// backup's copy kept under backup.encrypt_local), recorded under name.
func (m *Manager) restoreTestFile(ctx context.Context, path, name string) (*store.RestoreTest, error) {
	select {
	case m.restoreMu <- struct{}{}:
	default:
		return nil, ErrRestoreBusy
	}
	defer func() { <-m.restoreMu }()
	test := &store.RestoreTest{BackupSource: name, StartedAt: m.opts.Now().UTC()}
	if err := m.opts.Store.CreateRestoreTest(ctx, test); err != nil {
		return nil, err
	}
	return m.executeRestore(ctx, test, path, nil)
}

// StartRestoreTest records a running restore test and finishes it in the
// background, like StartRun. A bad source is refused (ErrInvalidSource)
// before anything is recorded; ErrRestoreBusy when one is running.
func (m *Manager) StartRestoreTest(ctx context.Context, source string) (*store.RestoreTest, error) {
	select {
	case m.restoreMu <- struct{}{}:
	default:
		return nil, ErrRestoreBusy
	}
	test, path, pickErr, err := m.beginRestore(ctx, source)
	if err != nil {
		<-m.restoreMu
		return nil, err
	}
	snapshot := *test
	go func() {
		defer func() { <-m.restoreMu }()
		_, _ = m.executeRestore(context.WithoutCancel(ctx), test, path, pickErr)
	}()
	return &snapshot, nil
}

// beginRestore picks the dump and records a running test. pickErr is a
// failure to find a dump for an empty source: it is recorded as a failed
// test, so the sentinel sees it. Any returned err means nothing was recorded.
func (m *Manager) beginRestore(ctx context.Context, source string) (test *store.RestoreTest, path string, pickErr, err error) {
	path, name, pickErr := m.restoreSource(source)
	if pickErr != nil && source != "" {
		return nil, "", nil, fmt.Errorf("%w: %w", ErrInvalidSource, pickErr) // a bad request, not a failed test
	}
	if name == "" {
		name = "latest"
	}
	test = &store.RestoreTest{BackupSource: name, StartedAt: m.opts.Now().UTC()}
	if err := m.opts.Store.CreateRestoreTest(ctx, test); err != nil {
		return nil, "", nil, err
	}
	return test, path, pickErr, nil
}

func (m *Manager) executeRestore(ctx context.Context, test *store.RestoreTest, path string, pickErr error) (*store.RestoreTest, error) {
	runErr := pickErr
	if runErr == nil {
		var counts *RestoreCounts
		if counts, runErr = m.opts.Restorer.RunRestoreTest(ctx, path); runErr == nil {
			test.ThreadsCount, test.UsersCount, test.WorkspacesCount = counts.ThreadsCount, counts.UsersCount, counts.WorkspacesCount
			test.MemoriesCount = counts.MemoriesCount
			runErr = counts.check()
		}
	}
	return m.finishRestore(ctx, test, runErr)
}

func (m *Manager) finishRestore(ctx context.Context, test *store.RestoreTest, runErr error) (*store.RestoreTest, error) {
	finished := m.opts.Now().UTC()
	test.FinishedAt = &finished
	test.Status = store.StatusOK
	if runErr != nil {
		test.Status, test.Error = store.StatusFailed, runErr.Error()
		m.opts.Logger.Error("restore test failed", "source", test.BackupSource, "err", runErr)
	}
	if err := m.opts.Store.UpdateRestoreTest(context.WithoutCancel(ctx), *test); err != nil {
		return test, errors.Join(runErr, err)
	}
	return test, runErr
}

// restoreSource resolves source to a plain local dump.
func (m *Manager) restoreSource(source string) (path, name string, err error) {
	if source != "" {
		if strings.HasSuffix(source, ".age") {
			return "", source, errors.New("backup: cannot restore-test an encrypted dump here: the age private key is kept off this server " +
				"(with backup.encrypt_local, the scheduled backup on backup.restore_test_weekday tests its plain dump before it is encrypted)")
		}
		path, err = m.LocalDumpPath(source)
		return path, source, err
	}
	dumps, err := m.localDumps()
	if err != nil {
		return "", "", err
	}
	for _, d := range dumps {
		if !d.Encrypted {
			return d.Path, d.Filename, nil
		}
	}
	if len(dumps) > 0 {
		return "", "", errors.New("backup: local dumps are all encrypted (backup.encrypt_local) and the age private key is kept off this server; restore-test needs a plain dump " +
			"(the scheduled backup on backup.restore_test_weekday tests its plain dump before it is encrypted)")
	}
	return "", "", errors.New("backup: no local dumps to restore-test")
}
