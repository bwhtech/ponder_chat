package release

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// DeployRequest is POST /api/releases/deploy.
type DeployRequest struct {
	// Version is a `v*` tag or its bare version: "v0.4.0" or "0.4.0".
	Version string `json:"version"`
	// DrainMode is "safe" (default: wait for running replies) or "force".
	DrainMode string `json:"drainMode"`
	// TimeoutSeconds bounds the safe drain; 0 means the default (120s).
	TimeoutSeconds int `json:"timeoutSeconds,omitempty"`
	// ForceAfterTimeout goes on when the safe drain times out, instead of
	// cancelling the update.
	ForceAfterTimeout bool `json:"forceAfterTimeout,omitempty"`
}

// maxDrainTimeout bounds timeoutSeconds.
const maxDrainTimeout = time.Hour

type plannedLayer struct {
	kind      string // "server", "web", or "native"
	hash      string
	asset     GitHubAsset
	sha256    string
	reuseFrom string
}

// deployPlan is one deploy's fixed inputs and what its steps learn.
type deployPlan struct {
	version      string
	tag          string
	assetName    string
	releaseName  string
	releaseDir   string
	stagingFile  string
	extractDir   string
	previousName string
	drainMode    string
	drainTimeout time.Duration
	forceAfter   bool

	// Legacy monolithic release fields (layered == false).
	asset  GitHubAsset
	sha256 string

	// Layered release fields (layered == true).
	layered     bool
	manifest    *Manifest
	manifestRaw []byte
	layers      []plannedLayer
	hostABI     string

	backup    *store.BackupRun
	draining  bool
	extracted bool
	// configTouched is set once apply-config started: the live systemd unit
	// and Caddyfile may be the new release's, so a failure puts the previous
	// release's back.
	configTouched bool
}

// StartDeploy validates req, takes the deploy lock and runs the update in
// the background. The returned run is "running"; follow it with Subscribe or
// the store. It returns store.ErrDeployInProgress when a deploy is running,
// and errors wrapping ErrInvalid for bad requests.
func (m *Manager) StartDeploy(ctx context.Context, actor string, req DeployRequest) (*store.DeployRun, error) {
	version, err := normalizeVersion(req.Version, false)
	if err != nil {
		return nil, err
	}
	drainMode := req.DrainMode
	if drainMode == "" {
		drainMode = DrainSafe
	}
	if drainMode != DrainSafe && drainMode != DrainForce {
		return nil, fmt.Errorf("%w: drainMode must be %q or %q", ErrInvalid, DrainSafe, DrainForce)
	}
	timeout := m.opts.DefaultDrainTimeout
	if req.TimeoutSeconds < 0 || time.Duration(req.TimeoutSeconds)*time.Second > maxDrainTimeout {
		return nil, fmt.Errorf("%w: timeoutSeconds must be between 1 and %d", ErrInvalid, int(maxDrainTimeout.Seconds()))
	}
	if req.TimeoutSeconds > 0 {
		timeout = time.Duration(req.TimeoutSeconds) * time.Second
	}
	l, err := m.readLayout()
	if err != nil {
		return nil, err
	}

	releaseName := m.opts.Now().UTC().Format("20060102-150405") + "-" + version
	p := &deployPlan{
		version:      version,
		tag:          "v" + version,
		assetName:    PonderAssetName(version),
		releaseName:  releaseName,
		releaseDir:   filepath.Join(m.releasesDir(), releaseName),
		stagingFile:  filepath.Join(m.stagingDir(), PonderAssetName(version)),
		extractDir:   filepath.Join(m.stagingDir(), "extract-"+releaseName),
		previousName: l.current,
		drainMode:    drainMode,
		drainTimeout: timeout,
		forceAfter:   req.ForceAfterTimeout,
	}
	run := store.DeployRun{
		Actor:       actor,
		Target:      store.TargetPonderChat,
		FromVersion: m.releaseVersion(l.current),
		ToVersion:   version,
		Steps:       newSteps(deploySteps),
	}
	if run.FromVersion == "" {
		run.FromVersion = l.current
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
		m.runDeploy(bg, t, p)
	}()
	return &snapshot, nil
}

func (m *Manager) runDeploy(ctx context.Context, t *tracker, p *deployPlan) {
	defer func() {
		_ = os.RemoveAll(p.extractDir)
	}()

	// abort ends a deploy that failed before the swap: drain goes off and the
	// half-made release directory is removed.
	abort := func(step string, err error) {
		t.fail(step, err.Error())
		if p.draining {
			if derr := m.opts.Ponder.SetDrain(ctx, false); derr != nil {
				m.log.Error("turn drain mode off after a failed deploy", "err", derr)
			}
		}
		if p.configTouched && p.previousName != "" {
			if cerr := m.opts.System.ApplyConfig(ctx, p.previousName); cerr != nil {
				m.log.Error("apply the previous release's server config after a failed deploy", "release", p.previousName, "err", cerr)
			}
		}
		if p.extracted {
			_ = os.RemoveAll(p.releaseDir)
		}
		t.finish(store.StatusFailed, fmt.Sprintf("%s: %v", step, err))
	}

	steps := []struct {
		name string
		run  func(context.Context, *tracker, *deployPlan) (string, error)
	}{
		{StepPreflight, m.preflight},
		{StepDownload, m.download},
		{StepPrepare, m.prepare},
		{StepPreBackup, m.preBackup},
		{StepDrain, m.drain},
		{StepMigrateConfig, m.migrateAndConfig},
	}
	for _, s := range steps {
		t.start(s.name, "")
		msg, err := s.run(ctx, t, p)
		if err != nil {
			abort(s.name, err)
			return
		}
		if msg == skippedMessage {
			t.skip(s.name, p.skipReason())
			continue
		}
		t.ok(s.name, msg)
	}

	t.start(StepSwapVerify, "")
	msg, verifyErr := m.swapAndVerify(ctx, t, p)
	if verifyErr != nil {
		t.fail(StepSwapVerify, verifyErr.Error())
		m.autoRollback(ctx, t, p, verifyErr)
		return
	}
	t.ok(StepSwapVerify, msg)
	t.skip(StepAutoRollback, "not needed")

	t.start(StepPrune, "")
	if p.previousName != "" {
		if err := swapSymlink(filepath.Join(m.releasesDir(), p.previousName), m.previousLink()); err != nil {
			m.log.Warn("update the previous link", "err", err)
		}
	}
	removed, err := pruneReleases(m.releasesDir(), m.opts.KeepReleases, p.releaseName, p.previousName)
	switch {
	case err != nil:
		// The update itself worked; a leftover directory is only disk space.
		t.fail(StepPrune, err.Error())
	case len(removed) == 0:
		t.ok(StepPrune, "nothing to remove")
	default:
		t.ok(StepPrune, "removed "+strings.Join(removed, ", "))
	}
	// The release is unpacked and live; remove the staged archive so .staging stays empty.
	pruneStagedArchives(m.stagingDir(), "")
	t.finish(store.StatusOK, "")
}

// skippedMessage is returned by a step that did not apply.
const skippedMessage = "\x00skipped"

func (p *deployPlan) skipReason() string {
	if p.drainMode == DrainForce {
		return "force: not waiting for running replies"
	}
	return "skipped"
}

// preflight: free disk, host platform, and the release with its checksums.
// Layered releases validate release-manifest.json and Node ABI here so bad
// releases fail before any archive downloads.
func (m *Manager) preflight(ctx context.Context, _ *tracker, p *deployPlan) (string, error) {
	if m.opts.HostOS != "linux" || m.opts.HostArch != "amd64" {
		return "", fmt.Errorf("Ponder Chat releases are built for linux-x64; this host is %s-%s", m.opts.HostOS, m.opts.HostArch)
	}
	for _, dir := range []string{m.releasesDir(), m.stagingDir()} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", err
		}
	}
	free, err := m.opts.System.FreeDiskBytes(m.opts.RootDir)
	if err != nil {
		return "", err
	}
	if free < m.opts.MinFreeBytes {
		return "", fmt.Errorf("only %s free in %s; an update needs %s", gb(free), m.opts.RootDir, gb(m.opts.MinFreeBytes))
	}
	rel, err := m.opts.GitHub.ReleaseByTag(ctx, p.tag)
	if err != nil {
		return "", err
	}
	sums, err := m.fetchChecksums(ctx, rel)
	if err != nil {
		return "", err
	}

	if mfAsset, ok := rel.Asset(ManifestFile); ok {
		return m.preflightLayered(ctx, p, rel, mfAsset, sums, free)
	}

	asset, ok := rel.Asset(p.assetName)
	if !ok {
		return "", fmt.Errorf("release %s has no %s", p.tag, p.assetName)
	}
	sum, ok := sums[p.assetName]
	if !ok {
		return "", fmt.Errorf("%s does not list %s", ChecksumsAsset, p.assetName)
	}
	p.asset, p.sha256 = asset, sum
	return fmt.Sprintf("%s free; %s found (%s)", gb(free), p.assetName, mb(asset.Size)), nil
}

func (m *Manager) preflightLayered(ctx context.Context, p *deployPlan, rel *GitHubRelease, mfAsset GitHubAsset, sums map[string]string, free uint64) (string, error) {
	wantSum, ok := sums[ManifestFile]
	if !ok {
		return "", fmt.Errorf("%s does not list %s", ChecksumsAsset, ManifestFile)
	}
	var buf bytes.Buffer
	if err := m.opts.GitHub.DownloadAsset(ctx, mfAsset, &limitedWriter{w: &buf, n: 1 << 20}); err != nil {
		return "", err
	}
	raw := buf.Bytes()
	sumBytes := sha256.Sum256(raw)
	if got := hex.EncodeToString(sumBytes[:]); got != wantSum {
		return "", fmt.Errorf("%w: %s is %s, %s says %s", ErrChecksum, ManifestFile, got, ChecksumsAsset, wantSum)
	}
	var mf Manifest
	if err := json.Unmarshal(raw, &mf); err != nil {
		return "", fmt.Errorf("the release has no usable %s: %w", ManifestFile, err)
	}
	abi, err := m.validateManifest(ctx, &mf, p.version)
	if err != nil {
		return "", err
	}
	if mf.Layers == nil || mf.Layers.Server.Asset == "" || mf.Layers.Web.Asset == "" {
		return "", fmt.Errorf("%s is missing required layer entries", ManifestFile)
	}

	prevDir := ""
	var prevMF *Manifest
	if p.previousName != "" {
		prevDir = filepath.Join(m.releasesDir(), p.previousName)
		if pm, err := readManifest(prevDir); err == nil {
			prevMF = pm
		}
	}

	specs := []struct {
		kind  string
		layer ReleaseLayer
	}{
		{"server", mf.Layers.Server},
		{"web", mf.Layers.Web},
	}
	if mf.Layers.Native != nil && mf.Layers.Native.Asset != "" {
		specs = append(specs, struct {
			kind  string
			layer ReleaseLayer
		}{"native", *mf.Layers.Native})
	}

	var (
		planned       []plannedLayer
		downloadBytes int64
		downloadCount int
		reusedNames   []string
	)
	for _, spec := range specs {
		pl := plannedLayer{kind: spec.kind, hash: spec.layer.Hash}
		if prevDir != "" && canReuseLayer(prevDir, prevMF, &mf, spec.kind) {
			pl.reuseFrom = prevDir
			reusedNames = append(reusedNames, spec.kind)
		} else {
			asset, ok := rel.Asset(spec.layer.Asset)
			if !ok {
				return "", fmt.Errorf("release %s has no %s", p.tag, spec.layer.Asset)
			}
			sum, ok := sums[spec.layer.Asset]
			if !ok {
				return "", fmt.Errorf("%s does not list %s", ChecksumsAsset, spec.layer.Asset)
			}
			pl.asset, pl.sha256 = asset, sum
			downloadBytes += asset.Size
			downloadCount++
		}
		planned = append(planned, pl)
	}

	p.layered = true
	p.manifest = &mf
	p.manifestRaw = raw
	p.layers = planned
	p.hostABI = abi

	if len(reusedNames) > 0 {
		return fmt.Sprintf("%s free; %d of %d layers to download (%s; reusing %s)",
			gb(free), downloadCount, len(planned), mb(downloadBytes), strings.Join(reusedNames, ", ")), nil
	}
	return fmt.Sprintf("%s free; %d layers to download (%s)", gb(free), downloadCount, mb(downloadBytes)), nil
}

func (m *Manager) validateManifest(ctx context.Context, mf *Manifest, wantVersion string) (string, error) {
	if mf.Version != wantVersion {
		return "", fmt.Errorf("%s says version %q, expected %q", ManifestFile, mf.Version, wantVersion)
	}
	if mf.Platform != "linux" || mf.Arch != "x64" {
		return "", fmt.Errorf("the release is built for %s-%s, not linux-x64", mf.Platform, mf.Arch)
	}
	abi, err := m.opts.System.NodeABI(ctx)
	if err != nil {
		return "", fmt.Errorf("read this VM's Node ABI: %w", err)
	}
	if mf.NodeABI != abi {
		return "", fmt.Errorf("Node ABI mismatch: the release is built for ABI %s (Node %s), this VM's Node is ABI %s; refusing to install native modules that will not load",
			mf.NodeABI, mf.NodeVersion, abi)
	}
	return abi, nil
}

func canReuseLayer(prevDir string, prevMF, targetMF *Manifest, kind string) bool {
	if prevMF == nil || prevMF.Layers == nil || targetMF.Layers == nil {
		return false
	}
	switch kind {
	case "server":
		if prevMF.Layers.Server.Hash == "" || prevMF.Layers.Server.Hash != targetMF.Layers.Server.Hash {
			return false
		}
		return regularFileExists(filepath.Join(prevDir, ".output", "server", "index.mjs")) &&
			pathExists(filepath.Join(prevDir, "node_modules", ".bin", "bootstrap"))
	case "web":
		if prevMF.Layers.Web.Hash == "" || prevMF.Layers.Web.Hash != targetMF.Layers.Web.Hash {
			return false
		}
		return regularFileExists(filepath.Join(prevDir, "dist", "index.html"))
	case "native":
		if prevMF.Layers.Native == nil || targetMF.Layers.Native == nil {
			return false
		}
		if prevMF.Layers.Native.Hash == "" || prevMF.Layers.Native.Hash != targetMF.Layers.Native.Hash {
			return false
		}
		if prevMF.NodeABI != targetMF.NodeABI {
			return false
		}
		info, err := os.Stat(filepath.Join(prevDir, ".output", "server", "node_modules"))
		return err == nil && info.IsDir()
	default:
		return false
	}
}

func pathExists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// fetchChecksums downloads and parses the release's checksums.txt.
func (m *Manager) fetchChecksums(ctx context.Context, rel *GitHubRelease) (map[string]string, error) {
	asset, ok := rel.Asset(ChecksumsAsset)
	if !ok {
		return nil, fmt.Errorf("release %s has no %s", rel.TagName, ChecksumsAsset)
	}
	var buf bytes.Buffer
	if err := m.opts.GitHub.DownloadAsset(ctx, asset, &limitedWriter{w: &buf, n: 1 << 20}); err != nil {
		return nil, err
	}
	return parseChecksums(buf.Bytes())
}

// fetchChecksum downloads the release's checksums.txt and returns the
// sha256 listed for assetName.
func (m *Manager) fetchChecksum(ctx context.Context, rel *GitHubRelease, assetName string) (string, error) {
	sums, err := m.fetchChecksums(ctx, rel)
	if err != nil {
		return "", err
	}
	sum, ok := sums[assetName]
	if !ok {
		return "", fmt.Errorf("%s does not list %s", ChecksumsAsset, assetName)
	}
	return sum, nil
}

// download: fetch into .staging (reusing cached archives whose sha256 matches),
// unpack safely (reusing unchanged layers from disk in layered releases), and
// check the manifest against this VM.
func (m *Manager) download(ctx context.Context, _ *tracker, p *deployPlan) (string, error) {
	if _, err := os.Stat(p.releaseDir); err == nil {
		return "", fmt.Errorf("%s already exists", p.releaseDir)
	}
	if p.layered {
		return m.downloadLayered(ctx, p)
	}
	return m.downloadMonolithic(ctx, p)
}

func (m *Manager) downloadMonolithic(ctx context.Context, p *deployPlan) (string, error) {
	cached, err := m.downloadVerified(ctx, p.asset, p.sha256, p.stagingFile)
	if err != nil {
		return "", err
	}
	_ = os.RemoveAll(p.extractDir)
	if err := extractTarGz(p.stagingFile, p.extractDir); err != nil {
		return "", fmt.Errorf("unpack %s: %w", p.assetName, err)
	}
	if err := os.Rename(p.extractDir, p.releaseDir); err != nil {
		return "", err
	}
	p.extracted = true

	mf, err := readManifest(p.releaseDir)
	if err != nil {
		return "", fmt.Errorf("the release has no usable %s: %w", ManifestFile, err)
	}
	abi, err := m.validateManifest(ctx, mf, p.version)
	if err != nil {
		return "", err
	}
	if cached {
		return fmt.Sprintf("reused cached archive (sha256 %s verified); unpacked to %s (Node ABI %s)", p.sha256[:12], p.releaseName, abi), nil
	}
	return fmt.Sprintf("sha256 %s verified; unpacked to %s (Node ABI %s)", p.sha256[:12], p.releaseName, abi), nil
}

func (m *Manager) downloadLayered(ctx context.Context, p *deployPlan) (string, error) {
	keep := map[string]bool{}
	for _, layer := range p.layers {
		if layer.reuseFrom == "" {
			keep[layer.asset.Name] = true
		}
	}
	pruneStagedArchivesKeep(m.stagingDir(), keep)

	_ = os.RemoveAll(p.extractDir)
	if err := os.MkdirAll(p.extractDir, 0o755); err != nil {
		return "", err
	}

	var (
		downloaded      []string
		cachedNames     []string
		reusedNames     []string
		downloadedBytes int64
	)
	for _, layer := range p.layers {
		if layer.reuseFrom != "" {
			if err := reuseLayer(layer.kind, layer.reuseFrom, p.extractDir); err != nil {
				return "", fmt.Errorf("reuse %s layer: %w", layer.kind, err)
			}
			reusedNames = append(reusedNames, layer.kind)
			continue
		}
		dest := filepath.Join(m.stagingDir(), layer.asset.Name)
		cached, err := m.downloadVerifiedKeep(ctx, layer.asset, layer.sha256, dest, keep)
		if err != nil {
			return "", err
		}
		if err := extractTarZstInto(dest, p.extractDir); err != nil {
			return "", fmt.Errorf("unpack %s: %w", layer.asset.Name, err)
		}
		if cached {
			cachedNames = append(cachedNames, layer.kind)
		} else {
			downloaded = append(downloaded, layer.kind)
			downloadedBytes += layer.asset.Size
		}
	}

	// Write the checksum-verified release-manifest.json so even a reused server
	// layer carries the new version, commit, and layer metadata.
	if err := os.WriteFile(filepath.Join(p.extractDir, ManifestFile), p.manifestRaw, 0o644); err != nil {
		return "", fmt.Errorf("write %s: %w", ManifestFile, err)
	}
	if err := os.Rename(p.extractDir, p.releaseDir); err != nil {
		return "", err
	}
	p.extracted = true

	var parts []string
	if len(downloaded) > 0 {
		parts = append(parts, fmt.Sprintf("downloaded %s (%s)", strings.Join(downloaded, "+"), mb(downloadedBytes)))
	}
	if len(cachedNames) > 0 {
		parts = append(parts, "reused cached "+strings.Join(cachedNames, "+"))
	}
	if len(reusedNames) > 0 {
		parts = append(parts, "reused "+strings.Join(reusedNames, "+")+" from "+p.previousName)
	}
	parts = append(parts, fmt.Sprintf("unpacked to %s (Node ABI %s)", p.releaseName, p.hostABI))
	return strings.Join(parts, "; "), nil
}

func reuseLayer(kind, prevDir, extractDir string) error {
	switch kind {
	case "web":
		return reuseTree(filepath.Join(prevDir, "dist"), filepath.Join(extractDir, "dist"), nil)
	case "native":
		return reuseTree(
			filepath.Join(prevDir, ".output", "server", "node_modules"),
			filepath.Join(extractDir, ".output", "server", "node_modules"),
			nil,
		)
	case "server":
		if err := reuseTree(filepath.Join(prevDir, ".output"), filepath.Join(extractDir, ".output"), func(rel string) bool {
			return rel == "server/node_modules" || strings.HasPrefix(rel, "server/node_modules/")
		}); err != nil {
			return err
		}
		for _, dir := range []string{"deploy", "scripts"} {
			src := filepath.Join(prevDir, dir)
			if pathExists(src) {
				if err := reuseTree(src, filepath.Join(extractDir, dir), nil); err != nil {
					return err
				}
			}
		}
		if src := filepath.Join(prevDir, "sandbox", "pyodide"); pathExists(src) {
			if err := reuseTree(src, filepath.Join(extractDir, "sandbox", "pyodide"), func(rel string) bool {
				return rel == "vendor" || rel == ".deno" || rel == "node_modules" || rel == ".hash"
			}); err != nil {
				return err
			}
		}
		if src := filepath.Join(prevDir, "node_modules", ".bin"); pathExists(src) {
			if err := reuseTree(src, filepath.Join(extractDir, "node_modules", ".bin"), nil); err != nil {
				return err
			}
		}
		if pkg := filepath.Join(prevDir, "package.json"); regularFileExists(pkg) {
			info, err := os.Stat(pkg)
			if err != nil {
				return err
			}
			if err := linkOrCopyFile(pkg, filepath.Join(extractDir, "package.json"), info); err != nil {
				return err
			}
		}
		return nil
	default:
		return fmt.Errorf("unknown layer %q", kind)
	}
}

// downloadVerified reuses dest if it already exists with the expected sha256;
// otherwise it streams asset to a temp file, checks its sha256, and renames it
// into place. On checksum mismatch, the file is removed and the error wraps
// ErrChecksum.
func (m *Manager) downloadVerified(ctx context.Context, asset GitHubAsset, want, dest string) (bool, error) {
	return m.downloadVerifiedKeep(ctx, asset, want, dest, map[string]bool{filepath.Base(dest): true})
}

func (m *Manager) downloadVerifiedKeep(ctx context.Context, asset GitHubAsset, want, dest string, keep map[string]bool) (bool, error) {
	if got, err := fileSHA256(dest); err == nil && got == want {
		return true, nil
	}
	_ = os.Remove(dest)
	pruneStagedArchivesKeep(filepath.Dir(dest), keep)

	part := dest + ".part"
	f, err := os.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return false, err
	}
	h := sha256.New()
	dlErr := m.opts.GitHub.DownloadAsset(ctx, asset, io.MultiWriter(f, h))
	closeErr := f.Close()
	if dlErr == nil {
		dlErr = closeErr
	}
	if dlErr != nil {
		_ = os.Remove(part)
		return false, dlErr
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		_ = os.Remove(part)
		return false, fmt.Errorf("%w: %s is %s, checksums.txt says %s", ErrChecksum, asset.Name, got, want)
	}
	if err := os.Rename(part, dest); err != nil {
		_ = os.Remove(part)
		return false, err
	}
	return false, nil
}

func fileSHA256(path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", os.ErrNotExist
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// pruneStagedArchives removes cached release archives and partial downloads
// from dir, keeping keepBase (when non-empty).
func pruneStagedArchives(dir, keepBase string) {
	keep := map[string]bool{}
	if keepBase != "" {
		keep[keepBase] = true
	}
	pruneStagedArchivesKeep(dir, keep)
}

func pruneStagedArchivesKeep(dir string, keep map[string]bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if keep[name] {
			continue
		}
		if strings.HasPrefix(name, "ponder-chat-") && isStagedArchive(name) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}

func isStagedArchive(name string) bool {
	for _, suffix := range []string{".tar.gz", ".tar.gz.part", ".tar.zst", ".tar.zst.part"} {
		if strings.HasSuffix(name, suffix) {
			return true
		}
	}
	return false
}

// prepare: the Python sandbox (reused when its hash matches), precompressed
// .br/.gz copies for new dist/ text files, and the previous release's recent
// dist/assets.
func (m *Manager) prepare(ctx context.Context, _ *tracker, p *deployPlan) (string, error) {
	var notes []string
	prevDir := ""
	if p.previousName != "" {
		prevDir = filepath.Join(m.releasesDir(), p.previousName)
	}
	note, err := m.preparePyodide(ctx, p.releaseDir, prevDir)
	if err != nil {
		return "", err
	}
	notes = append(notes, note)
	reusedPre, compressedPre, err := precompressWeb(p.releaseDir, prevDir)
	if err != nil {
		return "", fmt.Errorf("precompress dist: %w", err)
	}
	if reusedPre > 0 || compressedPre > 0 {
		notes = append(notes, fmt.Sprintf("web precompressed (%d new, %d reused)", compressedPre, reusedPre))
	}
	if prevDir != "" {
		n, err := carryOverAssets(filepath.Join(prevDir, "dist", "assets"), filepath.Join(p.releaseDir, "dist", "assets"),
			m.opts.AssetCarryover, m.opts.Now())
		if err != nil {
			return "", fmt.Errorf("carry over dist/assets: %w", err)
		}
		notes = append(notes, fmt.Sprintf("kept %d asset(s) from %s", n, p.previousName))
	}
	return strings.Join(notes, "; "), nil
}

// pyodideFiles are hashed in deploy/release.sh's order.
var pyodideFiles = []string{"package-lock.json", "packages.ts", "setup.sh"}

// pyodideHash is deploy/release.sh's SANDBOX_HASH: the first 16 hex of the
// sha256 of the three files concatenated.
func pyodideHash(sandboxDir string) (string, error) {
	h := sha256.New()
	for _, name := range pyodideFiles {
		data, err := os.ReadFile(filepath.Join(sandboxDir, name))
		if err != nil {
			return "", err
		}
		h.Write(data)
	}
	return hex.EncodeToString(h.Sum(nil))[:16], nil
}

func (m *Manager) preparePyodide(ctx context.Context, releaseDir, prevDir string) (string, error) {
	sandbox := filepath.Join(releaseDir, "sandbox", "pyodide")
	if _, err := os.Stat(sandbox); errors.Is(err, fs.ErrNotExist) {
		return "no Python sandbox in this release", nil
	}
	hash, err := pyodideHash(sandbox)
	if err != nil {
		return "", fmt.Errorf("hash the Python sandbox: %w", err)
	}
	note := ""
	if prevDir != "" && m.canReusePyodide(filepath.Join(prevDir, "sandbox", "pyodide"), hash) {
		prevSandbox := filepath.Join(prevDir, "sandbox", "pyodide")
		for _, dir := range []string{"node_modules", "vendor"} {
			dst := filepath.Join(sandbox, dir)
			if err := os.RemoveAll(dst); err != nil {
				return "", err
			}
			if err := copyTree(filepath.Join(prevSandbox, dir), dst); err != nil {
				return "", fmt.Errorf("reuse the Python sandbox's %s: %w", dir, err)
			}
		}
		note = "Python sandbox reused from " + filepath.Base(prevDir)
	} else {
		if err := m.opts.System.RunPyodideSetup(ctx, releaseDir); err != nil {
			return "", fmt.Errorf("set up the Python sandbox: %w", err)
		}
		note = "Python sandbox set up (" + hash + ")"
	}
	if err := os.WriteFile(filepath.Join(sandbox, ".hash"), []byte(hash+"\n"), 0o644); err != nil {
		return "", err
	}
	return note, nil
}

func (m *Manager) canReusePyodide(prevSandbox, hash string) bool {
	data, err := os.ReadFile(filepath.Join(prevSandbox, ".hash"))
	if err != nil || strings.TrimSpace(string(data)) != hash {
		return false
	}
	for _, dir := range []string{"node_modules", "vendor"} {
		if info, err := os.Stat(filepath.Join(prevSandbox, dir)); err != nil || !info.IsDir() {
			return false
		}
	}
	return true
}

// preBackup: the pre-update dump, linked to the deploy run.
func (m *Manager) preBackup(ctx context.Context, t *tracker, p *deployPlan) (string, error) {
	if m.opts.PreBackup == nil {
		return "", errors.New("no pre-update backup is configured")
	}
	run, err := m.opts.PreBackup(ctx, store.TriggerPreUpdate, p.version)
	if err != nil {
		return "", fmt.Errorf("pre-update backup: %w", err)
	}
	if run == nil || run.ID == "" {
		return "", errors.New("pre-update backup returned no run")
	}
	if run.Status != store.StatusOK {
		return "", fmt.Errorf("pre-update backup %s ended %q: %s", run.ID, run.Status, run.Error)
	}
	p.backup = run
	t.run.PreBackupID = run.ID
	msg := "backup " + run.ID
	if run.LocalPath != "" {
		msg += " at " + run.LocalPath
	}
	return msg, nil
}

// drain: in safe mode, stop new messages and wait for running replies.
func (m *Manager) drain(ctx context.Context, t *tracker, p *deployPlan) (string, error) {
	if p.drainMode == DrainForce {
		return skippedMessage, nil
	}
	if err := m.opts.Ponder.SetDrain(ctx, true); err != nil {
		return "", fmt.Errorf("turn drain mode on: %w (choose Force to update anyway)", err)
	}
	p.draining = true
	deadline := m.opts.Now().Add(p.drainTimeout)
	// active is the last verified count; nil while Ponder Chat does not
	// answer or cannot read its runs. Only a verified 0 ends the drain.
	var active *int
	unknown := "Ponder Chat has not answered"
	for {
		status, err := m.opts.Ponder.Status(ctx)
		switch {
		case err != nil:
			active, unknown = nil, "Ponder Chat did not answer: "+err.Error()
		case !status.DBOk || status.ActiveRuns == nil:
			active, unknown = nil, "Ponder Chat could not read its runs from the database"
		case *status.ActiveRuns == 0:
			return "no replies running", nil
		default:
			active = status.ActiveRuns
			t.progress(StepDrain, fmt.Sprintf("waiting for %d running repl%s", *active, plural(*active, "y", "ies")))
		}
		if active == nil {
			t.progress(StepDrain, "waiting for an active run count ("+unknown+")")
		}
		if !m.opts.Now().Before(deadline) {
			break
		}
		if err := sleep(ctx, m.opts.PollInterval); err != nil {
			return "", err
		}
	}
	// Force after timeout accepts cutting running replies short, not an
	// update while nobody knows whether the database is there.
	if active != nil && p.forceAfter {
		return fmt.Sprintf("%d repl%s still running after %s; going on (force after timeout)",
			*active, plural(*active, "y", "ies"), p.drainTimeout), nil
	}
	if err := m.opts.Ponder.SetDrain(ctx, false); err != nil {
		m.log.Error("turn drain mode off after the drain timed out", "err", err)
	} else {
		p.draining = false
	}
	if active == nil {
		return "", fmt.Errorf("could not verify the active run count after %s (%s); update cancelled and drain mode turned off (choose Force to update anyway)",
			p.drainTimeout, unknown)
	}
	return "", fmt.Errorf("%d repl%s still running after %s; update cancelled and drain mode turned off",
		*active, plural(*active, "y", "ies"), p.drainTimeout)
}

// migrateAndConfig: workflow migrations, then systemd units and Caddyfile.
func (m *Manager) migrateAndConfig(ctx context.Context, _ *tracker, p *deployPlan) (string, error) {
	if err := m.opts.System.RunBootstrap(ctx, p.releaseDir); err != nil {
		return "", fmt.Errorf("workflow migrations: %w", err)
	}
	p.configTouched = true
	if err := m.opts.System.ApplyConfig(ctx, p.releaseName); err != nil {
		return "", fmt.Errorf("apply server config: %w", err)
	}
	return "migrations ran; server config applied", nil
}

// swapAndVerify flips current to the new release, restarts and waits for
// health.
func (m *Manager) swapAndVerify(ctx context.Context, t *tracker, p *deployPlan) (string, error) {
	if err := swapSymlink(p.releaseDir, m.currentLink()); err != nil {
		return "", fmt.Errorf("switch current: %w", err)
	}
	t.progress(StepSwapVerify, "current -> "+p.releaseName+"; restarting")
	if err := m.opts.System.RestartApp(ctx); err != nil {
		return "", fmt.Errorf("restart: %w", err)
	}
	status, err := m.waitHealthy(ctx, t, StepSwapVerify)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s is live and healthy (version %s)", p.releaseName, status.Version), nil
}

// waitHealthy polls Ponder Chat until it reports healthy or HealthTimeout.
func (m *Manager) waitHealthy(ctx context.Context, t *tracker, step string) (PonderStatus, error) {
	deadline := m.opts.Now().Add(m.opts.HealthTimeout)
	var last PonderStatus
	var lastErr error
	for {
		status, err := m.opts.Ponder.Status(ctx)
		if err == nil && status.Healthy() {
			return status, nil
		}
		last, lastErr = status, err
		if !m.opts.Now().Before(deadline) {
			break
		}
		if t != nil {
			t.progress(step, "waiting for health")
		}
		if err := sleep(ctx, m.opts.PollInterval); err != nil {
			return last, err
		}
	}
	if lastErr != nil {
		return last, fmt.Errorf("not healthy after %s: %w", m.opts.HealthTimeout, lastErr)
	}
	return last, fmt.Errorf("not healthy after %s: dbOk=%t webBuildPresent=%t workerLockHeld=%t",
		m.opts.HealthTimeout, last.DBOk, last.WebBuildPresent, last.WorkerLockHeld)
}

// autoRollback flips back to the previous release after a failed health
// check and warns that migrations may have run.
func (m *Manager) autoRollback(ctx context.Context, t *tracker, p *deployPlan, cause error) {
	warning := m.deployMigrationWarning(p)
	if p.previousName == "" {
		t.fail(StepAutoRollback, "no previous release to roll back to")
		t.finish(store.StatusFailed, fmt.Sprintf("%s did not become healthy (%v) and there is no previous release. %s",
			p.releaseName, cause, warning))
		return
	}
	t.start(StepAutoRollback, "rolling back to "+p.previousName)
	prevDir := filepath.Join(m.releasesDir(), p.previousName)
	err := swapSymlink(prevDir, m.currentLink())
	configNote := ""
	if err == nil && p.configTouched {
		// The new release's systemd unit and Caddyfile are live: put the
		// previous release's back. A failure here is reported, but the code
		// rollback goes on.
		if cerr := m.opts.System.ApplyConfig(ctx, filepath.Base(prevDir)); cerr != nil {
			m.log.Error("apply the previous release's server config during auto-rollback", "release", p.previousName, "err", cerr)
			configNote = fmt.Sprintf(" The previous release's server config could not be applied (%v): the systemd unit and Caddyfile may still be %s's.", cerr, p.releaseName)
		}
	}
	if err == nil {
		err = m.opts.System.RestartApp(ctx)
	}
	if err == nil {
		_, err = m.waitHealthy(ctx, t, StepAutoRollback)
	}
	if err != nil {
		t.fail(StepAutoRollback, err.Error())
		t.finish(store.StatusFailed, fmt.Sprintf("%s did not become healthy (%v); rolling back to %s failed too (%v). %s",
			p.releaseName, cause, p.previousName, err, warning))
		return
	}
	t.ok(StepAutoRollback, "back on "+p.previousName+"."+configNote+" "+warning)
	t.finish(store.StatusRolledBack, fmt.Sprintf("%s did not become healthy (%v); rolled back to %s.%s %s",
		p.releaseName, cause, p.previousName, configNote, warning))
}

func (m *Manager) deployMigrationWarning(p *deployPlan) string {
	where := ""
	if p.backup != nil {
		where = fmt.Sprintf(" Restore pre-update backup %s", p.backup.ID)
		if p.backup.LocalPath != "" {
			where += " (" + p.backup.LocalPath + ")"
		}
		where += " to roll the database back too."
	}
	return fmt.Sprintf("Migration warning: %s's workflow migrations already ran, and the app may have run its own at start-up; the database was not rolled back.%s",
		p.version, where)
}

func sleep(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func gb(n uint64) string { return fmt.Sprintf("%.1f GB", float64(n)/(1<<30)) }
func mb(n int64) string  { return fmt.Sprintf("%.1f MB", float64(n)/(1<<20)) }

// limitedWriter fails once more than n bytes are written.
type limitedWriter struct {
	w io.Writer
	n int64
}

func (l *limitedWriter) Write(b []byte) (int, error) {
	if int64(len(b)) > l.n {
		return 0, errors.New("download is larger than expected")
	}
	l.n -= int64(len(b))
	return l.w.Write(b)
}
