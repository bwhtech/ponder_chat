package release

import (
	"context"
	"fmt"
	"path/filepath"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// Rollback step names.
const (
	StepRollbackSwap   = "swap"
	StepRollbackVerify = "verify"
)

// Rollback points current at releaseName (the previous release when empty),
// restarts Ponder Chat and checks its health in the background. The code
// goes back; the database does not, so the run's swap step carries
// MigrationWarning.
func (m *Manager) Rollback(ctx context.Context, actor, releaseName string) (*store.DeployRun, error) {
	l, err := m.readLayout()
	if err != nil {
		return nil, err
	}
	if releaseName == "" {
		releaseName = l.previous
		if releaseName == "" {
			return nil, fmt.Errorf("%w: there is no previous release to roll back to", ErrInvalid)
		}
	}
	if !releaseNamePattern.MatchString(releaseName) || releaseName == "." || releaseName == ".." {
		return nil, fmt.Errorf("%w: invalid release name %q", ErrInvalid, releaseName)
	}
	if !l.has(releaseName) {
		return nil, fmt.Errorf("%w: release %q is not installed", ErrInvalid, releaseName)
	}
	if releaseName == l.current {
		return nil, fmt.Errorf("%w: %s is already live", ErrInvalid, releaseName)
	}
	warning := m.MigrationWarning(ctx, releaseName)

	run := store.DeployRun{
		Actor:       actor,
		Target:      store.TargetPonderChat,
		FromVersion: m.releaseVersion(l.current),
		ToVersion:   m.releaseVersion(releaseName),
		Steps:       newSteps([]string{StepRollbackSwap, StepRollbackVerify}),
	}
	if run.FromVersion == "" {
		run.FromVersion = l.current
	}
	if run.ToVersion == "" {
		run.ToVersion = releaseName
	}
	if err := m.opts.Store.TryStartDeployRun(ctx, &run); err != nil {
		return nil, err
	}
	bg := context.WithoutCancel(ctx)
	t := m.newTracker(bg, run)
	snapshot := t.snapshot()
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		m.runRollback(bg, t, l.current, releaseName, warning)
	}()
	return &snapshot, nil
}

func (m *Manager) runRollback(ctx context.Context, t *tracker, from, to, warning string) {
	t.start(StepRollbackSwap, "")
	// The target release's systemd unit and Caddyfile, so the server config
	// matches the code. The helper validates them before it replaces
	// anything, so on failure nothing has changed.
	if err := m.opts.System.ApplyConfig(ctx, to); err != nil {
		t.fail(StepRollbackSwap, "apply "+to+"'s server config: "+err.Error())
		t.finish(store.StatusFailed, "apply server config: "+err.Error())
		return
	}
	if err := swapSymlink(filepath.Join(m.releasesDir(), to), m.currentLink()); err != nil {
		t.fail(StepRollbackSwap, err.Error())
		t.finish(store.StatusFailed, "switch current: "+err.Error())
		return
	}
	if err := m.opts.System.RestartApp(ctx); err != nil {
		t.fail(StepRollbackSwap, "current -> "+to+"; restart failed: "+err.Error())
		t.finish(store.StatusFailed, "restart: "+err.Error()+". "+warning)
		return
	}
	t.ok(StepRollbackSwap, "current -> "+to+"; restarted. "+warning)

	t.start(StepRollbackVerify, "")
	status, err := m.waitHealthy(ctx, t, StepRollbackVerify)
	if err != nil {
		t.fail(StepRollbackVerify, err.Error())
		t.finish(store.StatusFailed, fmt.Sprintf("%s is live but %v. %s", to, err, warning))
		return
	}
	if from != "" {
		if err := swapSymlink(filepath.Join(m.releasesDir(), from), m.previousLink()); err != nil {
			m.log.Warn("update the previous link", "err", err)
		}
	}
	t.ok(StepRollbackVerify, fmt.Sprintf("%s is live and healthy (version %s)", to, status.Version))
	t.finish(store.StatusOK, "")
}

// MigrationWarning explains that a rollback leaves the database as it is,
// and names the latest pre-update backup to restore if migrations ran after
// releaseName. POST /api/releases/rollback returns it.
func (m *Manager) MigrationWarning(ctx context.Context, releaseName string) string {
	base := fmt.Sprintf("Rolling back changes the code only. If a later release ran database migrations after %s, the database is still on the newer schema.", releaseName)
	runs, err := m.opts.Store.ListBackupRuns(ctx, 200)
	if err != nil {
		return base + " Could not read the backup history: " + err.Error()
	}
	for _, r := range runs {
		if r.Trigger != store.TriggerPreUpdate || r.Status != store.StatusOK {
			continue
		}
		where := ""
		if r.LocalPath != "" {
			where = ", " + r.LocalPath
		}
		return fmt.Sprintf("%s To roll it back too, restore the latest pre-update backup %s (taken %s before %s%s).",
			base, r.ID, r.StartedAt.UTC().Format(time.RFC3339), r.ReleaseVersion, where)
	}
	return base + " No pre-update backup is recorded."
}
