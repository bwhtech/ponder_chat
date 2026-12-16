package release

import (
	"archive/tar"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

func TestDeployHappyPath(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))

	run := e.deploy(DeployRequest{Version: "v" + newVersion})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q, error = %q, steps = %+v", run.Status, run.Error, run.Steps)
	}
	if run.FromVersion != "0.3.0" || run.ToVersion != newVersion || run.Actor != "ops@example.com" {
		t.Errorf("run = %+v", run)
	}
	for _, name := range deploySteps {
		want := store.StepOK
		if name == StepAutoRollback {
			want = store.StepSkipped
		}
		if s := stepByName(t, run, name); s.Status != want {
			t.Errorf("step %s = %q (%s), want %q", name, s.Status, s.Message, want)
		}
	}
	if len(e.backups) != 1 || run.PreBackupID != e.backups[0] {
		t.Errorf("preBackupId = %q, backups = %v", run.PreBackupID, e.backups)
	}

	// The new release is live; previous points at the old one.
	current := e.currentTarget()
	if !strings.HasSuffix(current, "-"+newVersion) {
		t.Fatalf("current -> %q", current)
	}
	if target, _ := os.Readlink(filepath.Join(e.root, "previous")); filepath.Base(target) != prevName {
		t.Errorf("previous -> %q", target)
	}
	newDir := "releases/" + current + "/"
	if got := e.read(newDir + "dist/index.html"); got != "<html>"+newVersion {
		t.Errorf("index.html = %q", got)
	}
	if link, err := os.Readlink(filepath.Join(e.root, newDir+"node_modules/.bin/bootstrap")); err != nil || link != "../pkg/cli.js" {
		t.Errorf("bootstrap symlink = %q, %v", link, err)
	}

	// Python sandbox reused, not rebuilt; .hash written.
	sys := e.sys.snapshot()
	if len(sys.pyodide) != 0 {
		t.Errorf("RunPyodideSetup called %v; the hash matched", sys.pyodide)
	}
	if got := e.read(newDir + "sandbox/pyodide/vendor/pyodide.wasm"); got != "wasm" {
		t.Errorf("vendor not reused: %q", got)
	}
	if link, _ := os.Readlink(filepath.Join(e.root, newDir+"sandbox/pyodide/node_modules/link.js")); link != "pyodide/index.js" {
		t.Errorf("node_modules symlink not kept: %q", link)
	}
	if got := strings.TrimSpace(e.read(newDir + "sandbox/pyodide/.hash")); got != testPyodideHash(sandboxFiles) {
		t.Errorf(".hash = %q", got)
	}

	// Recent old assets carried over with their mtime, stale ones not, new files never overwritten.
	if got := e.read(newDir + "dist/assets/old-recent.js"); got != "recent" {
		t.Errorf("old-recent.js = %q", got)
	}
	src, _ := os.Stat(filepath.Join(e.releasesDir(), prevName, "dist/assets/old-recent.js"))
	dst, _ := os.Stat(filepath.Join(e.root, newDir+"dist/assets/old-recent.js"))
	if !src.ModTime().Equal(dst.ModTime()) {
		t.Errorf("mtime not kept: %v vs %v", src.ModTime(), dst.ModTime())
	}
	if _, err := os.Stat(filepath.Join(e.root, newDir+"dist/assets/old-stale.js")); !os.IsNotExist(err) {
		t.Errorf("old-stale.js (20 days) was carried over: %v", err)
	}
	if got := e.read(newDir + "dist/assets/shared.js"); got != "shared from "+newVersion {
		t.Errorf("shared.js overwritten by the old release: %q", got)
	}

	// Safe drain, migrations, config, one restart.
	if got := e.ponder.drains(); !reflect.DeepEqual(got, []bool{true}) {
		t.Errorf("drain calls = %v", got)
	}
	if len(sys.bootstrap) != 1 || filepath.Base(sys.bootstrap[0]) != current {
		t.Errorf("bootstrap = %v", sys.bootstrap)
	}
	if !reflect.DeepEqual(sys.configs, []string{current}) {
		t.Errorf("apply-config = %v", sys.configs)
	}
	if sys.restarts != 1 {
		t.Errorf("restarts = %d", sys.restarts)
	}

	// Staging is cleaned up.
	if entries, _ := os.ReadDir(filepath.Join(e.root, ".staging")); len(entries) != 0 {
		t.Errorf(".staging not empty: %v", entries)
	}
}

func TestDeployReusesCachedTarballAfterFailure(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	asset := PonderAssetName(newVersion)

	// First attempt fails after download, during apply-config.
	e.sys.applyErr = errors.New("apply-config boom")
	first := e.deploy(DeployRequest{Version: newVersion})
	if first.Status != store.StatusFailed {
		t.Fatalf("first status = %q, want failed", first.Status)
	}
	if got := e.gh.downloadCount(asset); got != 1 {
		t.Fatalf("downloads after first attempt = %d, want 1", got)
	}
	// The verified tarball stays cached in .staging for retry.
	staged := filepath.Join(e.root, ".staging", asset)
	if _, err := os.Stat(staged); err != nil {
		t.Fatalf("expected cached tarball at %s: %v", staged, err)
	}

	// Retry succeeds without re-downloading the tarball from GitHub.
	e.sys.applyErr = nil
	second := e.deploy(DeployRequest{Version: newVersion})
	if second.Status != store.StatusOK {
		t.Fatalf("second status = %q, error = %q", second.Status, second.Error)
	}
	if got := e.gh.downloadCount(asset); got != 1 {
		t.Fatalf("downloads after retry = %d, want 1 (should reuse cached tarball)", got)
	}
	if s := stepByName(t, second, StepDownload); !strings.Contains(s.Message, "reused cached archive") {
		t.Errorf("download step message = %q, want cache reuse note", s.Message)
	}
	// Once the deploy succeeds, .staging is cleaned up.
	if entries, _ := os.ReadDir(filepath.Join(e.root, ".staging")); len(entries) != 0 {
		t.Errorf(".staging not empty after successful retry: %v", entries)
	}
}

func TestDeployRejectsChecksumMismatch(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	tarball := ponderTarball(t, tarballOpts{})
	e.gh.addRelease("v"+newVersion, map[string][]byte{
		PonderAssetName(newVersion): tarball,
		ChecksumsAsset:              []byte(strings.Repeat("ab", 32) + "  " + PonderAssetName(newVersion) + "\n"),
	}, false)

	run := e.deploy(DeployRequest{Version: newVersion})

	if run.Status != store.StatusFailed {
		t.Fatalf("status = %q", run.Status)
	}
	if s := stepByName(t, run, StepDownload); s.Status != store.StepFailed || !strings.Contains(s.Message, "sha256") {
		t.Errorf("download step = %+v", s)
	}
	if names := newReleaseDirs(t, e.releasesDir()); !reflect.DeepEqual(names, []string{prevName}) {
		t.Errorf("releases = %v", names)
	}
	if e.currentTarget() != prevName {
		t.Errorf("current moved to %q", e.currentTarget())
	}
	if len(e.backups) != 0 || len(e.ponder.drains()) != 0 {
		t.Errorf("went past download: backups %v, drains %v", e.backups, e.ponder.drains())
	}
}

func TestDeployRefusesNodeABIMismatch(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{abi: "127"}))

	run := e.deploy(DeployRequest{Version: newVersion})

	if run.Status != store.StatusFailed {
		t.Fatalf("status = %q", run.Status)
	}
	s := stepByName(t, run, StepDownload)
	if s.Status != store.StepFailed || !strings.Contains(s.Message, "Node ABI mismatch") {
		t.Errorf("download step = %+v", s)
	}
	if names := newReleaseDirs(t, e.releasesDir()); !reflect.DeepEqual(names, []string{prevName}) {
		t.Errorf("the refused release was left behind: %v", names)
	}
}

func TestDeployRefusesWrongArchAndMissingManifest(t *testing.T) {
	for name, opts := range map[string]tarballOpts{
		"arm64 release": {arch: "arm64"},
		"no manifest":   {noManifest: true},
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t)
			e.installPrevious("")
			e.publish(newVersion, ponderTarball(t, opts))
			run := e.deploy(DeployRequest{Version: newVersion})
			if run.Status != store.StatusFailed || stepByName(t, run, StepDownload).Status != store.StepFailed {
				t.Fatalf("run = %+v", run)
			}
		})
	}
}

func TestDeployRefusesNonX64Host(t *testing.T) {
	e := newTestEnv(t)
	e.opts.HostArch = "arm64"
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	run := e.deploy(DeployRequest{Version: newVersion})
	if s := stepByName(t, run, StepPreflight); s.Status != store.StepFailed || !strings.Contains(s.Message, "linux-x64") {
		t.Fatalf("preflight = %+v", s)
	}
}

func TestDeployRefusesLowDisk(t *testing.T) {
	e := newTestEnv(t)
	e.sys.free = 1 << 30
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	run := e.deploy(DeployRequest{Version: newVersion})
	if s := stepByName(t, run, StepPreflight); s.Status != store.StepFailed || !strings.Contains(s.Message, "free") {
		t.Fatalf("preflight = %+v", s)
	}
}

func TestDeployRunsPyodideSetupWhenHashChanged(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("0000000000000000")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))

	run := e.deploy(DeployRequest{Version: newVersion})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	sys := e.sys.snapshot()
	if len(sys.pyodide) != 1 {
		t.Fatalf("RunPyodideSetup calls = %v", sys.pyodide)
	}
	newDir := "releases/" + e.currentTarget() + "/sandbox/pyodide/"
	if got := e.read(newDir + "vendor/built-fresh"); got != "fresh" {
		t.Errorf("setup output missing: %q", got)
	}
	if _, err := os.Stat(filepath.Join(e.root, newDir, "vendor/pyodide.wasm")); !os.IsNotExist(err) {
		t.Errorf("old vendor copied despite a hash change")
	}
	if got := strings.TrimSpace(e.read(newDir + ".hash")); got != testPyodideHash(sandboxFiles) {
		t.Errorf(".hash = %q", got)
	}
}

func TestSafeDrainWaitsForRepliesToFinish(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.ponder.active = []int{3, 2, 1, 0}

	run := e.deploy(DeployRequest{Version: newVersion, DrainMode: DrainSafe, TimeoutSeconds: 5})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	if s := stepByName(t, run, StepDrain); s.Status != store.StepOK || s.Message != "no replies running" {
		t.Errorf("drain step = %+v", s)
	}
}

func TestSafeDrainTimeoutCancelsAndTurnsDrainOff(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.ponder.active = []int{2}

	start := time.Now()
	run := e.deploy(DeployRequest{Version: newVersion, TimeoutSeconds: 1})

	if time.Since(start) < time.Second {
		t.Errorf("gave up before the 1s timeout")
	}
	if run.Status != store.StatusFailed {
		t.Fatalf("status = %q", run.Status)
	}
	s := stepByName(t, run, StepDrain)
	if s.Status != store.StepFailed || !strings.Contains(s.Message, "2 replies still running") {
		t.Errorf("drain step = %+v", s)
	}
	if got := e.ponder.drains(); !reflect.DeepEqual(got, []bool{true, false}) {
		t.Errorf("drain calls = %v, want on then off", got)
	}
	if e.ponder.draining {
		t.Errorf("Ponder Chat left draining")
	}
	sys := e.sys.snapshot()
	if len(sys.bootstrap) != 0 || sys.restarts != 0 {
		t.Errorf("went past drain: bootstrap %v, restarts %d", sys.bootstrap, sys.restarts)
	}
	if e.currentTarget() != prevName {
		t.Errorf("current moved")
	}
	if names := newReleaseDirs(t, e.releasesDir()); !reflect.DeepEqual(names, []string{prevName}) {
		t.Errorf("cancelled release left behind: %v", names)
	}
	for _, name := range []string{StepMigrateConfig, StepSwapVerify, StepPrune} {
		if got := stepByName(t, run, name).Status; got != store.StepSkipped {
			t.Errorf("step %s = %q, want skipped", name, got)
		}
	}
}

// A database that does not answer gives activeRuns null: that is not 0, so
// the update must not go on, even with force after timeout.
func TestSafeDrainRefusesAnUnknownRunCount(t *testing.T) {
	for _, forceAfter := range []bool{false, true} {
		t.Run(fmt.Sprintf("forceAfter=%t", forceAfter), func(t *testing.T) {
			e := newTestEnv(t)
			e.installPrevious("")
			e.publish(newVersion, ponderTarball(t, tarballOpts{}))
			e.ponder.active = []int{-1}

			run := e.deploy(DeployRequest{Version: newVersion, TimeoutSeconds: 1, ForceAfterTimeout: forceAfter})

			if run.Status != store.StatusFailed {
				t.Fatalf("status = %q, want failed", run.Status)
			}
			s := stepByName(t, run, StepDrain)
			if s.Status != store.StepFailed || !strings.Contains(s.Message, "could not verify the active run count") {
				t.Errorf("drain step = %+v", s)
			}
			if got := e.ponder.drains(); !reflect.DeepEqual(got, []bool{true, false}) {
				t.Errorf("drain calls = %v, want on then off", got)
			}
			if sys := e.sys.snapshot(); len(sys.bootstrap) != 0 || sys.restarts != 0 {
				t.Errorf("went past drain: bootstrap %v, restarts %d", sys.bootstrap, sys.restarts)
			}
		})
	}
}

// A count read while the database is down is not trusted either, and a later
// verified 0 ends the drain.
func TestSafeDrainWaitsThroughAnUnknownRunCount(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.ponder.active = []int{-1, -1, 1, 0}

	run := e.deploy(DeployRequest{Version: newVersion, TimeoutSeconds: 5})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	if s := stepByName(t, run, StepDrain); s.Message != "no replies running" {
		t.Errorf("drain step = %+v", s)
	}
}

func TestPonderStatusKeepsANullRunCount(t *testing.T) {
	var status PonderStatus
	if err := json.Unmarshal([]byte(`{"activeRuns":null,"dbOk":false}`), &status); err != nil {
		t.Fatal(err)
	}
	if status.ActiveRuns != nil {
		t.Errorf("activeRuns null decoded as %d", *status.ActiveRuns)
	}
	if err := json.Unmarshal([]byte(`{"activeRuns":0,"dbOk":true}`), &status); err != nil {
		t.Fatal(err)
	}
	if status.ActiveRuns == nil || *status.ActiveRuns != 0 {
		t.Errorf("activeRuns 0 decoded as %v", status.ActiveRuns)
	}
}

func TestSafeDrainForceAfterTimeoutGoesOn(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.ponder.active = []int{1}

	run := e.deploy(DeployRequest{Version: newVersion, TimeoutSeconds: 1, ForceAfterTimeout: true})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	if s := stepByName(t, run, StepDrain); !strings.Contains(s.Message, "force after timeout") {
		t.Errorf("drain step = %+v", s)
	}
}

func TestForceDrainModeSkipsDrain(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.ponder.active = []int{4}

	run := e.deploy(DeployRequest{Version: newVersion, DrainMode: DrainForce})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	if s := stepByName(t, run, StepDrain); s.Status != store.StepSkipped {
		t.Errorf("drain step = %+v", s)
	}
	if got := e.ponder.drains(); len(got) != 0 {
		t.Errorf("drain calls = %v", got)
	}
}

func TestHealthFailureRollsBackWithMigrationWarning(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	// Unhealthy whenever the new release is live.
	e.ponder.healthy = func() bool {
		target, _ := os.Readlink(filepath.Join(e.root, "current"))
		return filepath.Base(target) == prevName
	}

	run := e.deploy(DeployRequest{Version: newVersion})

	if run.Status != store.StatusRolledBack {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	if e.currentTarget() != prevName {
		t.Errorf("current -> %q, want %q", e.currentTarget(), prevName)
	}
	if stepByName(t, run, StepSwapVerify).Status != store.StepFailed {
		t.Errorf("swap-and-verify = %+v", stepByName(t, run, StepSwapVerify))
	}
	if s := stepByName(t, run, StepAutoRollback); s.Status != store.StepOK {
		t.Errorf("auto-rollback = %+v", s)
	}
	if stepByName(t, run, StepPrune).Status != store.StepSkipped {
		t.Errorf("prune ran after a rollback")
	}
	for _, want := range []string{"Migration warning", run.PreBackupID, "/var/backups/ponder-chat/pre-update-0.4.0.dump", "rolled back to " + prevName} {
		if !strings.Contains(run.Error, want) {
			t.Errorf("error %q does not mention %q", run.Error, want)
		}
	}
	if got := e.sys.snapshot().restarts; got != 2 {
		t.Errorf("restarts = %d, want 2 (new, then old)", got)
	}
	// The new release's systemd unit and Caddyfile go too: the previous
	// release's are applied again before the restart that brings it back.
	calls := e.sys.snapshot().calls
	if len(calls) != 4 || !strings.HasPrefix(calls[0], "config ") || calls[1] != "restart" ||
		calls[2] != "config "+prevName || calls[3] != "restart" {
		t.Errorf("config and restart calls = %v, want [config <new> restart config %s restart]", calls, prevName)
	}
}

func TestPruneKeepsNewestByNameNotMtime(t *testing.T) {
	dir := t.TempDir()
	names := []string{
		"20260101-000000-0.1.0", "20260102-000000-0.2.0", "20260103-000000-0.3.0", "20260104-000000-0.4.0",
		"20260105-000000-0.5.0", "20260106-000000-0.6.0", "20260107-000000-0.7.0", "20260108-000000-0.8.0",
	}
	now := time.Now()
	for i, n := range names {
		if err := os.Mkdir(filepath.Join(dir, n), 0o755); err != nil {
			t.Fatal(err)
		}
		// The oldest name gets the newest mtime: mtime order would keep the wrong ones.
		mtime := now.Add(-time.Duration(i) * time.Hour)
		if err := os.Chtimes(filepath.Join(dir, n), mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	removed, err := pruneReleases(dir, 5, "20260102-000000-0.2.0", "")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"20260103-000000-0.3.0", "20260101-000000-0.1.0"}; !reflect.DeepEqual(removed, want) {
		t.Errorf("removed %v, want %v", removed, want)
	}
	want := []string{
		"20260108-000000-0.8.0", "20260107-000000-0.7.0", "20260106-000000-0.6.0",
		"20260105-000000-0.5.0", "20260104-000000-0.4.0", "20260102-000000-0.2.0",
	}
	if got := newReleaseDirs(t, dir); !reflect.DeepEqual(got, want) {
		t.Errorf("kept %v, want %v", got, want)
	}
}

func TestDeployPrunesOldReleases(t *testing.T) {
	e := newTestEnv(t)
	for _, n := range []string{"20250101-000000-old1", "20250102-000000-old2", "20250103-000000-old3", "20250104-000000-old4", "20250105-000000-old5"} {
		e.write("releases/"+n+"/x", "x", time.Now())
	}
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))

	run := e.deploy(DeployRequest{Version: newVersion})

	if run.Status != store.StatusOK {
		t.Fatalf("status = %q: %s", run.Status, run.Error)
	}
	got := newReleaseDirs(t, e.releasesDir())
	want := []string{e.currentTarget(), prevName, "20250105-000000-old5", "20250104-000000-old4", "20250103-000000-old3"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("kept %v, want %v", got, want)
	}
}

func TestDeployLockAllowsOneAtATime(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.backupGate = make(chan struct{})
	m := e.manager()

	first, err := m.StartDeploy(context.Background(), "a", DeployRequest{Version: newVersion})
	if err != nil {
		t.Fatal(err)
	}
	if first.Status != store.StatusRunning {
		t.Errorf("first status = %q", first.Status)
	}
	if _, err := m.StartDeploy(context.Background(), "b", DeployRequest{Version: newVersion}); !errors.Is(err, store.ErrDeployInProgress) {
		t.Errorf("second deploy: %v, want ErrDeployInProgress", err)
	}
	if _, err := m.Rollback(context.Background(), "b", ""); err == nil {
		t.Errorf("rollback during a deploy was allowed")
	}
	close(e.backupGate)
	m.Wait()
}

func TestStartDeployValidatesRequest(t *testing.T) {
	e := newTestEnv(t)
	m := e.manager()
	for _, req := range []DeployRequest{
		{Version: ""},
		{Version: "latest"},
		{Version: "v1.2"},
		{Version: "1.2.3; rm -rf /"},
		{Version: "1.2.3", DrainMode: "yolo"},
		{Version: "1.2.3", TimeoutSeconds: -1},
		{Version: "1.2.3", TimeoutSeconds: 99999},
	} {
		if _, err := m.StartDeploy(context.Background(), "a", req); !errors.Is(err, ErrInvalid) {
			t.Errorf("%+v: err = %v, want ErrInvalid", req, err)
		}
	}
}

func TestSubscribeStreamsProgressAndCloses(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.backupGate = make(chan struct{})
	m := e.manager()

	run, err := m.StartDeploy(context.Background(), "a", DeployRequest{Version: newVersion})
	if err != nil {
		t.Fatal(err)
	}
	events, cancel := m.Subscribe(run.ID)
	defer cancel()
	close(e.backupGate)

	var got []store.DeployRun
	timeout := time.After(10 * time.Second)
	for done := false; !done; {
		select {
		case ev, ok := <-events:
			if !ok {
				done = true
				break
			}
			got = append(got, ev)
		case <-timeout:
			t.Fatal("stream did not close")
		}
	}
	m.Wait()
	if len(got) < 2 {
		t.Fatalf("got %d events", len(got))
	}
	last := got[len(got)-1]
	if last.Status != store.StatusOK || last.FinishedAt == nil {
		t.Errorf("last event = %+v", last)
	}
	sawRunning := false
	for _, ev := range got {
		for _, s := range ev.Steps {
			if s.Status == store.StepRunning {
				sawRunning = true
			}
		}
	}
	if !sawRunning {
		t.Errorf("no event showed a running step")
	}

	// After the deploy, Subscribe returns a closed channel.
	late, lateCancel := m.Subscribe(run.ID)
	defer lateCancel()
	if _, ok := <-late; ok {
		t.Errorf("late subscriber got an event")
	}
}

func TestListReleases(t *testing.T) {
	e := newTestEnv(t)
	e.write("releases/20251201-000000-abc1234/x", "built on the VM", time.Time{})
	e.installPrevious("")
	e.write("releases/20261201-000000-0.4.0/"+ManifestFile, `{"version":"0.4.0"}`, time.Time{})
	// Rolled back: current is the middle release.
	e.publish("0.4.0", ponderTarball(t, tarballOpts{}))
	e.gh.addRelease("v0.5.0", map[string][]byte{"other.txt": []byte("x")}, true)
	e.gh.addRelease("ops/v0.2.0", map[string][]byte{OpsAssetName("0.2.0", "amd64"): []byte("bin")}, true)
	e.gh.addRelease("nightly", nil, false)
	e.ponder.active = []int{3}

	list, err := e.manager().ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, r := range list.Installed {
		names = append(names, r.Name)
	}
	if want := []string{"20261201-000000-0.4.0", prevName, "20251201-000000-abc1234"}; !reflect.DeepEqual(names, want) {
		t.Errorf("installed = %v, want %v", names, want)
	}
	if !list.Installed[1].Current || list.Installed[0].Current || !list.Installed[2].Previous {
		t.Errorf("current/previous flags = %+v", list.Installed)
	}
	if list.Installed[0].Version != "0.4.0" || list.Installed[2].Version != "" {
		t.Errorf("versions = %+v", list.Installed)
	}
	if list.CurrentVersion != "0.3.0" || list.CurrentReleaseDir != filepath.Join(e.releasesDir(), prevName) {
		t.Errorf("current = %q %q", list.CurrentVersion, list.CurrentReleaseDir)
	}
	if !list.PonderReachable || list.ActiveRuns == nil || *list.ActiveRuns != 3 {
		t.Errorf("ponder = %+v", list)
	}
	if len(list.PonderReleases) != 2 || len(list.OpsReleases) != 1 {
		t.Fatalf("ponder %+v, ops %+v", list.PonderReleases, list.OpsReleases)
	}
	byTag := map[string]ReleaseInfo{}
	for _, r := range append(list.PonderReleases, list.OpsReleases...) {
		byTag[r.Tag] = r
	}
	if r := byTag["v0.4.0"]; !r.HasAsset || r.Version != "0.4.0" || r.Body != "Notes for v0.4.0" {
		t.Errorf("v0.4.0 = %+v", r)
	}
	if r := byTag["v0.5.0"]; r.HasAsset {
		t.Errorf("v0.5.0 has no tarball but hasAsset = true")
	}
	if r := byTag["ops/v0.2.0"]; !r.HasAsset || r.AssetName != "ponder-ops-0.2.0-linux-amd64.tar.gz" {
		t.Errorf("ops/v0.2.0 = %+v", r)
	}
	if list.GitHubError != "" {
		t.Errorf("githubError = %q", list.GitHubError)
	}
}

func TestListReleasesWhenGitHubAndPonderAreDown(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.gh.status = http.StatusUnauthorized
	e.ponder.down = true

	list, err := e.manager().ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Installed) != 1 || !list.Installed[0].Current {
		t.Errorf("installed = %+v", list.Installed)
	}
	if list.GitHubError == "" || !list.GitHubAuthFailed {
		t.Errorf("github error not flagged: %q %v", list.GitHubError, list.GitHubAuthFailed)
	}
	if list.PonderReachable || list.PonderError == "" {
		t.Errorf("ponder down not reported: %+v", list)
	}
	if list.GitHubSyncedAt != nil || len(list.PonderReleases) != 0 || len(list.OpsReleases) != 0 {
		t.Errorf("expected no cached releases on fresh store: %+v", list)
	}
}

func TestListReleasesDegradesToPersistedCacheWhenRateLimited(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.gh.addRelease("ops/v0.2.0", map[string][]byte{OpsAssetName("0.2.0", "amd64"): opsArchive(t, "ops-bin")}, true)

	// Initial live sync populates both memory and ops.db.
	m1 := e.manager()
	first, err := m1.ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if first.GitHubError != "" || first.GitHubSyncedAt == nil || len(first.PonderReleases) != 1 || len(first.OpsReleases) != 1 {
		t.Fatalf("initial sync = %+v", first)
	}

	// GitHub REST API hits rate limit.
	e.gh.mu.Lock()
	e.gh.rateLimitAPI = true
	e.gh.mu.Unlock()

	// Same manager serves cached releases alongside the rate-limit error.
	degraded, err := m1.ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if degraded.GitHubError == "" || degraded.GitHubAuthFailed {
		t.Errorf("expected non-auth rate limit error, got err=%q auth=%v", degraded.GitHubError, degraded.GitHubAuthFailed)
	}
	if degraded.GitHubSyncedAt == nil || !degraded.GitHubSyncedAt.Equal(*first.GitHubSyncedAt) {
		t.Errorf("githubSyncedAt = %v, want %v", degraded.GitHubSyncedAt, first.GitHubSyncedAt)
	}
	if len(degraded.PonderReleases) != 1 || degraded.PonderReleases[0].Tag != "v"+newVersion || len(degraded.OpsReleases) != 1 {
		t.Errorf("cached releases missing: ponder=%+v ops=%+v", degraded.PonderReleases, degraded.OpsReleases)
	}

	// A brand-new Manager (simulating a ponder-ops restart) loads the cache from ops.db.
	m2, err := New(e.opts)
	if err != nil {
		t.Fatal(err)
	}
	afterRestart, err := m2.ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if afterRestart.GitHubError == "" || afterRestart.GitHubSyncedAt == nil || !afterRestart.GitHubSyncedAt.Equal(*first.GitHubSyncedAt) {
		t.Errorf("after restart metadata = err:%q syncedAt:%v", afterRestart.GitHubError, afterRestart.GitHubSyncedAt)
	}
	if len(afterRestart.PonderReleases) != 1 || afterRestart.PonderReleases[0].Tag != "v"+newVersion || len(afterRestart.OpsReleases) != 1 {
		t.Errorf("after restart releases = ponder:%+v ops:%+v", afterRestart.PonderReleases, afterRestart.OpsReleases)
	}
}

func TestDeployAndSelfUpdateFallBackToCachedReleaseWhenRateLimited(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	e.gh.addRelease("ops/v0.2.0", map[string][]byte{OpsAssetName("0.2.0", "amd64"): opsArchive(t, "new binary")}, true)

	// Use an unauthenticated public client so DownloadAsset fetches browser_download_url
	// while the REST API is rate-limited.
	pubClient := NewGitHubClient(testRepo, "")
	pubClient.BaseURL = e.gh.srv.URL
	e.opts.GitHub = pubClient

	// Sync once while GitHub API is available.
	syncer, err := New(e.opts)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := syncer.ListReleases(context.Background()); err != nil {
		t.Fatal(err)
	}

	// Rate-limit the REST API.
	e.gh.mu.Lock()
	e.gh.rateLimitAPI = true
	e.gh.mu.Unlock()

	// Fresh manager deploys Ponder Chat using cached metadata + public asset URL.
	run := e.deploy(DeployRequest{Version: "v" + newVersion})
	if run.Status != store.StatusOK {
		t.Fatalf("deploy during rate limit = %q (%s)", run.Status, run.Error)
	}

	// Fresh manager self-updates ponder-ops using cached metadata + public asset URL.
	binDir := t.TempDir()
	exe := filepath.Join(binDir, opsBinaryName)
	if err := os.WriteFile(exe, []byte("old binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	selfOpts := e.opts
	selfOpts.ExecPath = exe
	m, err := New(selfOpts)
	if err != nil {
		t.Fatal(err)
	}
	selfRun, err := m.SelfUpdate(context.Background(), "ops@example.com", "ops/v0.2.0")
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	final, _ := e.store.GetDeployRun(context.Background(), selfRun.ID)
	if final.Status != store.StatusOK {
		t.Fatalf("self-update during rate limit = %q (%s)", final.Status, final.Error)
	}
	if data, _ := os.ReadFile(exe); string(data) != "new binary" {
		t.Errorf("binary = %q, want new binary", data)
	}
}

func TestGitHubClient(t *testing.T) {
	gh := newFakeGitHub(t)
	gh.addRelease("v1.0.0", map[string][]byte{"a.txt": []byte("hello")}, false)
	c := gh.client()

	rel, err := c.ReleaseByTag(context.Background(), "v1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	asset, _ := rel.Asset("a.txt")
	if err := c.DownloadAsset(context.Background(), asset, &buf); err != nil || buf.String() != "hello" {
		t.Errorf("download = %q, %v", buf.String(), err)
	}
	if _, err := c.ReleaseByTag(context.Background(), "v9.9.9"); !errors.Is(err, ErrReleaseNotFound) {
		t.Errorf("missing tag: %v", err)
	}
	for _, auth := range gh.auth {
		if auth != "Bearer secret-token" {
			t.Errorf("Authorization = %q", auth)
		}
	}

	for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden} {
		gh.status = status
		if _, err := c.ListReleases(context.Background()); !errors.Is(err, ErrGitHubAuth) {
			t.Errorf("HTTP %d: %v, want ErrGitHubAuth", status, err)
		}
	}
}

func TestExtractRefusesUnsafeEntries(t *testing.T) {
	cases := map[string][]tarEntry{
		"dot-dot":           {{name: "../evil", body: "x"}},
		"nested dot-dot":    {{name: "a/../../evil", body: "x"}},
		"absolute":          {{name: "/tmp/evil", body: "x"}},
		"absolute symlink":  {{name: "link", typ: tar.TypeSymlink, link: "/etc"}},
		"escaping symlink":  {{name: "a/link", typ: tar.TypeSymlink, link: "../../outside"}},
		"symlink chain":     {{name: "d", typ: tar.TypeSymlink, link: "."}, {name: "d/x", typ: tar.TypeSymlink, link: ".."}},
		"write via symlink": {{name: "up", typ: tar.TypeSymlink, link: "sub/.."}, {name: "sub", typ: tar.TypeDir}, {name: "up/../evil", body: "x"}},
		"hardlink out":      {{name: "h", typ: tar.TypeLink, link: "../outside"}},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			parent := t.TempDir()
			src := filepath.Join(t.TempDir(), "r.tar.gz")
			if err := os.WriteFile(src, makeTarGz(t, entries), 0o644); err != nil {
				t.Fatal(err)
			}
			dest := filepath.Join(parent, "release")
			if err := extractTarGz(src, dest); err == nil {
				t.Fatalf("extract accepted %+v", entries)
			}
			for _, p := range []string{filepath.Join(parent, "evil"), filepath.Join(parent, "outside")} {
				if _, err := os.Lstat(p); err == nil {
					t.Errorf("%s was written outside the release", p)
				}
			}
		})
	}
}

func TestExtractKeepsModesMtimesAndInternalSymlinks(t *testing.T) {
	mtime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	src := filepath.Join(t.TempDir(), "r.tar.gz")
	data := makeTarGz(t, []tarEntry{
		{name: "./bin/", typ: tar.TypeDir},
		{name: "./bin/run", body: "#!/bin/sh", mode: 0o755, mtime: mtime},
		{name: "./bin/alias", typ: tar.TypeSymlink, link: "run"},
		{name: "./setuid", body: "x", mode: 0o4755},
	})
	if err := os.WriteFile(src, data, 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "release")
	if err := extractTarGz(src, dest); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dest, "bin/run"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o755 || !info.ModTime().Equal(mtime) {
		t.Errorf("bin/run mode %v mtime %v", info.Mode(), info.ModTime())
	}
	if link, _ := os.Readlink(filepath.Join(dest, "bin/alias")); link != "run" {
		t.Errorf("alias -> %q", link)
	}
	if info, _ := os.Stat(filepath.Join(dest, "setuid")); info.Mode()&os.ModeSetuid != 0 {
		t.Errorf("setuid bit kept")
	}
}

func TestRollbackToPrevious(t *testing.T) {
	e := newTestEnv(t)
	e.installPrevious("")
	e.publish(newVersion, ponderTarball(t, tarballOpts{}))
	deployed := e.deploy(DeployRequest{Version: newVersion})
	if deployed.Status != store.StatusOK {
		t.Fatalf("deploy: %s", deployed.Error)
	}
	newName := e.currentTarget()
	m := e.manager()

	warning := m.MigrationWarning(context.Background(), prevName)
	if !strings.Contains(warning, deployed.PreBackupID) || !strings.Contains(warning, "pre-update-0.4.0.dump") {
		t.Errorf("warning %q does not name the pre-update backup", warning)
	}

	run, err := m.Rollback(context.Background(), "ops@example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	final, _ := e.store.GetDeployRun(context.Background(), run.ID)
	if final.Status != store.StatusOK {
		t.Fatalf("rollback status = %q: %s", final.Status, final.Error)
	}
	if final.FromVersion != newVersion || final.ToVersion != "0.3.0" {
		t.Errorf("versions %q -> %q", final.FromVersion, final.ToVersion)
	}
	if e.currentTarget() != prevName {
		t.Errorf("current -> %q", e.currentTarget())
	}
	if target, _ := os.Readlink(filepath.Join(e.root, "previous")); filepath.Base(target) != newName {
		t.Errorf("previous -> %q, want %q", target, newName)
	}
	if s := stepByName(t, final, StepRollbackSwap); !strings.Contains(s.Message, deployed.PreBackupID) {
		t.Errorf("swap step %q lacks the migration warning", s.Message)
	}
	if got := e.sys.snapshot().restarts; got != 2 {
		t.Errorf("restarts = %d", got)
	}
	// The rollback applies the target release's systemd unit and Caddyfile
	// before it restarts.
	if calls := e.sys.snapshot().calls; !reflect.DeepEqual(calls, []string{"config " + newName, "restart", "config " + prevName, "restart"}) {
		t.Errorf("config and restart calls = %v", calls)
	}
}

func TestRollbackRefusesBadNames(t *testing.T) {
	e := newTestEnv(t)
	m := e.manager()
	if _, err := m.Rollback(context.Background(), "a", ""); !errors.Is(err, ErrInvalid) {
		t.Errorf("no releases: %v", err)
	}
	e.installPrevious("")
	for _, name := range []string{"../etc", "a/b", "nope", "..", prevName} {
		if _, err := m.Rollback(context.Background(), "a", name); !errors.Is(err, ErrInvalid) {
			t.Errorf("%q: %v, want ErrInvalid", name, err)
		}
	}
}

func opsArchive(t *testing.T, body string) []byte {
	return makeTarGz(t, []tarEntry{
		{name: "README.md", body: "readme"},
		{name: opsBinaryName, body: body, mode: 0o755},
	})
}

func TestSelfUpdateSwapsBinaryAndExits(t *testing.T) {
	e := newTestEnv(t)
	binDir := t.TempDir()
	exe := filepath.Join(binDir, opsBinaryName)
	if err := os.WriteFile(exe, []byte("old binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	e.opts.ExecPath = exe
	e.gh.addRelease("ops/v0.2.0", map[string][]byte{OpsAssetName("0.2.0", "amd64"): opsArchive(t, "new binary")}, true)
	m := e.manager()

	run, err := m.SelfUpdate(context.Background(), "ops@example.com", "ops/v0.2.0")
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()

	final, _ := e.store.GetDeployRun(context.Background(), run.ID)
	if final.Status != store.StatusOK || final.Target != store.TargetPonderOps || final.FromVersion != "0.1.0" || final.ToVersion != "0.2.0" {
		t.Fatalf("run = %+v", final)
	}
	if data, _ := os.ReadFile(exe); string(data) != "new binary" {
		t.Errorf("binary = %q", data)
	}
	if info, _ := os.Stat(exe); info.Mode().Perm() != 0o755 {
		t.Errorf("mode = %v", info.Mode())
	}
	if data, _ := os.ReadFile(exe + ".prev"); string(data) != "old binary" {
		t.Errorf(".prev = %q", data)
	}
	if _, err := os.Stat(exe + ".new"); !os.IsNotExist(err) {
		t.Errorf(".new left behind")
	}
	if got := e.sys.snapshot().exits; got != 1 {
		t.Errorf("SelfExit calls = %d", got)
	}
}

func TestSelfUpdateChecksumMismatchKeepsBinary(t *testing.T) {
	e := newTestEnv(t)
	binDir := t.TempDir()
	exe := filepath.Join(binDir, opsBinaryName)
	if err := os.WriteFile(exe, []byte("old binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	e.opts.ExecPath = exe
	asset := OpsAssetName("0.2.0", "amd64")
	e.gh.addRelease("ops/v0.2.0", map[string][]byte{
		asset:          opsArchive(t, "evil binary"),
		ChecksumsAsset: []byte(strings.Repeat("0", 64) + "  " + asset + "\n"),
	}, false)
	m := e.manager()

	run, err := m.SelfUpdate(context.Background(), "a", "0.2.0")
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	final, _ := e.store.GetDeployRun(context.Background(), run.ID)
	if final.Status != store.StatusFailed || stepByName(t, final, StepSelfVerify).Status != store.StepFailed {
		t.Fatalf("run = %+v", final)
	}
	if data, _ := os.ReadFile(exe); string(data) != "old binary" {
		t.Errorf("binary replaced: %q", data)
	}
	for _, p := range []string{exe + ".new", exe + ".prev"} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Errorf("%s exists", p)
		}
	}
	if got := e.sys.snapshot().exits; got != 0 {
		t.Errorf("exited after a failed update")
	}
	entries, _ := os.ReadDir(binDir)
	if len(entries) != 1 {
		t.Errorf("leftovers in the binary's dir: %v", entries)
	}
}

func TestParseChecksums(t *testing.T) {
	sum := strings.Repeat("a", 64)
	got, err := parseChecksums([]byte(sum + "  one.tar.gz\n" + strings.ToUpper(sum) + " *two.tar.gz\n\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got["one.tar.gz"] != sum || got["two.tar.gz"] != sum {
		t.Errorf("got %v", got)
	}
	if _, err := parseChecksums([]byte("nothex  a\n")); err == nil {
		t.Errorf("accepted a bad line")
	}
}
