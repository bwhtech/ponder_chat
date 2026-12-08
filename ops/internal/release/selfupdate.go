package release

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// Self-update step names.
const (
	StepSelfDownload = "download"
	StepSelfVerify   = "verify"
	StepSelfSwap     = "swap"
	StepSelfRestart  = "restart"
)

// opsBinaryName is the binary inside a GoReleaser archive.
const opsBinaryName = "ponder-ops"

// maxOpsBinaryBytes bounds the unpacked binary.
const maxOpsBinaryBytes = 512 << 20

// SelfUpdate replaces the ponder-ops binary with the `ops/v<version>`
// release and exits so systemd (Restart=always) starts it. The current
// binary is kept as ponder-ops.prev beside it.
func (m *Manager) SelfUpdate(ctx context.Context, actor, version string) (*store.DeployRun, error) {
	v, err := normalizeVersion(version, true)
	if err != nil {
		return nil, err
	}
	execPath, err := m.execPath()
	if err != nil {
		return nil, err
	}
	run := store.DeployRun{
		Actor:       actor,
		Target:      store.TargetPonderOps,
		FromVersion: m.opts.OpsVersion,
		ToVersion:   v,
		Steps:       newSteps([]string{StepSelfDownload, StepSelfVerify, StepSelfSwap, StepSelfRestart}),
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
		m.runSelfUpdate(bg, t, v, execPath)
	}()
	return &snapshot, nil
}

func (m *Manager) execPath() (string, error) {
	p := m.opts.ExecPath
	if p == "" {
		var err error
		if p, err = os.Executable(); err != nil {
			return "", fmt.Errorf("find the ponder-ops binary: %w", err)
		}
	}
	resolved, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", fmt.Errorf("find the ponder-ops binary: %w", err)
	}
	return resolved, nil
}

func (m *Manager) runSelfUpdate(ctx context.Context, t *tracker, version, execPath string) {
	dir := filepath.Dir(execPath)
	newPath := execPath + ".new"
	prevPath := execPath + ".prev"
	assetName := OpsAssetName(version, m.opts.HostArch)
	archive := filepath.Join(dir, "."+assetName+".download")
	defer os.Remove(archive)

	fail := func(step string, err error) {
		_ = os.Remove(newPath)
		t.fail(step, err.Error())
		t.finish(store.StatusFailed, fmt.Sprintf("%s: %v", step, err))
	}

	t.start(StepSelfDownload, "")
	tag := "ops/v" + version
	rel, err := m.opts.GitHub.ReleaseByTag(ctx, tag)
	if err != nil {
		fail(StepSelfDownload, err)
		return
	}
	asset, ok := rel.Asset(assetName)
	if !ok {
		fail(StepSelfDownload, fmt.Errorf("release %s has no %s", tag, assetName))
		return
	}
	sum, err := m.fetchChecksum(ctx, rel, assetName)
	if err != nil {
		fail(StepSelfDownload, err)
		return
	}
	t.ok(StepSelfDownload, fmt.Sprintf("%s (%s)", assetName, mb(asset.Size)))

	t.start(StepSelfVerify, "")
	if _, err := m.downloadVerified(ctx, asset, sum, archive); err != nil {
		fail(StepSelfVerify, err)
		return
	}
	if err := extractOpsBinary(archive, newPath); err != nil {
		fail(StepSelfVerify, err)
		return
	}
	t.ok(StepSelfVerify, "sha256 "+sum[:12]+" verified")

	t.start(StepSelfSwap, "")
	info, err := os.Stat(execPath)
	if err != nil {
		fail(StepSelfSwap, err)
		return
	}
	if err := copyFile(execPath, prevPath, info, false); err != nil {
		fail(StepSelfSwap, fmt.Errorf("keep the current binary as %s: %w", filepath.Base(prevPath), err))
		return
	}
	if err := os.Rename(newPath, execPath); err != nil {
		fail(StepSelfSwap, err)
		return
	}
	t.ok(StepSelfSwap, fmt.Sprintf("%s replaced; the old one is %s", filepath.Base(execPath), filepath.Base(prevPath)))

	delay := m.opts.SelfExitDelay
	t.ok(StepSelfRestart, fmt.Sprintf("exiting in %s; systemd starts %s", delay, version))
	t.finish(store.StatusOK, "")
	m.wg.Add(1)
	time.AfterFunc(delay, func() {
		defer m.wg.Done()
		m.opts.System.SelfExit()
	})
}

// extractOpsBinary writes the archive's top-level ponder-ops file to dest
// with mode 0755.
func extractOpsBinary(archive, dest string) error {
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("not a gzip file: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return fmt.Errorf("the archive has no %s binary", opsBinaryName)
		}
		if err != nil {
			return fmt.Errorf("read archive: %w", err)
		}
		if path.Clean(hdr.Name) != opsBinaryName || hdr.Typeflag != tar.TypeReg {
			continue
		}
		if hdr.Size <= 0 || hdr.Size > maxOpsBinaryBytes {
			return fmt.Errorf("%s in the archive is %d bytes", opsBinaryName, hdr.Size)
		}
		out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o755)
		if err != nil {
			return err
		}
		_, copyErr := io.CopyN(out, tr, hdr.Size)
		closeErr := out.Close()
		if copyErr == nil {
			copyErr = closeErr
		}
		if copyErr == nil {
			copyErr = os.Chmod(dest, 0o755)
		}
		if copyErr != nil {
			_ = os.Remove(dest)
		}
		return copyErr
	}
}
