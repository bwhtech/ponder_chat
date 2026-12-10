// Package release installs Ponder Chat releases from GitHub, rolls them back,
// and updates ponder-ops itself (docs/ops-console-plan.md, "Release packaging
// and safe updates").
//
// A Ponder Chat release is a tarball built by .github/workflows/release.yml
// (scripts/package-release.ts). It unpacks into
// <root_dir>/releases/<YYYYMMDD-HHMMSS>-<version>/, and <root_dir>/current
// points at the live one. Every change runs as a deploy_runs row whose steps
// are saved and broadcast to SSE subscribers as they happen.
package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// ErrInvalid wraps every refused request (bad version, release name or
// drain options); the API answers it with 400.
var ErrInvalid = errors.New("release: invalid request")

// PreBackupFunc takes the pre-update database dump. main wires it to
// internal/backup; trigger is store.TriggerPreUpdate.
type PreBackupFunc func(ctx context.Context, trigger, releaseVersion string) (*store.BackupRun, error)

// Drain modes for DeployRequest.
const (
	DrainSafe  = "safe"
	DrainForce = "force"
)

// Deploy step names, in order.
const (
	StepPreflight     = "preflight"
	StepDownload      = "download"
	StepPrepare       = "prepare"
	StepPreBackup     = "pre-backup"
	StepDrain         = "drain"
	StepMigrateConfig = "migrate-and-config"
	StepSwapVerify    = "swap-and-verify"
	StepAutoRollback  = "auto-rollback"
	StepPrune         = "prune"
)

var deploySteps = []string{
	StepPreflight, StepDownload, StepPrepare, StepPreBackup, StepDrain,
	StepMigrateConfig, StepSwapVerify, StepAutoRollback, StepPrune,
}

// ManifestFile is written at a release tarball's root by
// scripts/package-release.ts.
const ManifestFile = "release-manifest.json"

// ReleaseLayer names one content-addressed archive in a layered release.
type ReleaseLayer struct {
	Asset string `json:"asset"`
	Hash  string `json:"hash"`
}

// ReleaseLayers describes the split archives of a layered release.
type ReleaseLayers struct {
	Server ReleaseLayer  `json:"server"`
	Web    ReleaseLayer  `json:"web"`
	Native *ReleaseLayer `json:"native,omitempty"`
}

// Manifest is release-manifest.json.
type Manifest struct {
	Version               string         `json:"version"`
	Commit                string         `json:"commit"`
	BuiltAt               string         `json:"builtAt"`
	NodeABI               string         `json:"nodeAbi"`
	NodeVersion           string         `json:"nodeVersion"`
	Arch                  string         `json:"arch"`
	Platform              string         `json:"platform"`
	PyodideHash           string         `json:"pyodideHash"`
	BreakingWorkflowSteps bool           `json:"breakingWorkflowSteps"`
	Layers                *ReleaseLayers `json:"layers,omitempty"`
}

var (
	// releaseNamePattern is what ponder-ops-helper apply-config accepts.
	releaseNamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	versionPattern     = regexp.MustCompile(`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$`)
)

// Options configures a Manager. Store, GitHub, Ponder and System are required.
type Options struct {
	// RootDir is ponder.root_dir, e.g. /srv/ponder-chat.
	RootDir   string
	Store     *store.Store
	GitHub    GitHubClient
	Ponder    PonderClient
	System    SystemHelper
	PreBackup PreBackupFunc

	// OpsVersion is this binary's version, recorded as a self-update's
	// fromVersion.
	OpsVersion string
	// ExecPath is the ponder-ops binary that SelfUpdate replaces; default
	// os.Executable().
	ExecPath string
	// HostOS and HostArch default to runtime.GOOS and runtime.GOARCH.
	HostOS, HostArch string

	Logger *slog.Logger
	Now    func() time.Time

	// MinFreeBytes is the free space preflight needs; default 2 GB.
	MinFreeBytes uint64
	// PollInterval is how often drain and health checks poll; default 1s.
	PollInterval time.Duration
	// HealthTimeout bounds the post-restart health check; default 60s.
	HealthTimeout time.Duration
	// DefaultDrainTimeout applies when a request has no timeoutSeconds;
	// default 120s.
	DefaultDrainTimeout time.Duration
	// KeepReleases is how many releases prune keeps; default 5.
	KeepReleases int
	// AssetCarryover is how old a previous release's dist/assets file may be
	// and still be copied forward; default 14 days.
	AssetCarryover time.Duration
	// SelfExitDelay lets the last SSE event flush before a self-update
	// exits; default 500ms.
	SelfExitDelay time.Duration
}

// Manager runs release operations. One deploy, rollback or self-update runs
// per target at a time (store.TryStartDeployRun).
type Manager struct {
	opts Options
	log  *slog.Logger

	mu             sync.Mutex
	subs           map[string]map[int]chan store.DeployRun
	latest         map[string]store.DeployRun
	nextSub        int
	cachedReleases []GitHubRelease
	cachedAt       time.Time
	cacheLoaded    bool

	wg sync.WaitGroup
}

// New returns a Manager with defaults filled in.
func New(opts Options) (*Manager, error) {
	if opts.Store == nil || opts.GitHub == nil || opts.Ponder == nil || opts.System == nil {
		return nil, errors.New("release: Store, GitHub, Ponder and System are required")
	}
	if opts.RootDir == "" {
		return nil, errors.New("release: RootDir is required")
	}
	if opts.HostOS == "" {
		opts.HostOS = runtime.GOOS
	}
	if opts.HostArch == "" {
		opts.HostArch = runtime.GOARCH
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.OpsVersion == "" {
		opts.OpsVersion = "dev"
	}
	if opts.MinFreeBytes == 0 {
		opts.MinFreeBytes = 2 << 30
	}
	if opts.PollInterval <= 0 {
		opts.PollInterval = time.Second
	}
	if opts.HealthTimeout <= 0 {
		opts.HealthTimeout = 60 * time.Second
	}
	if opts.DefaultDrainTimeout <= 0 {
		opts.DefaultDrainTimeout = 120 * time.Second
	}
	if opts.KeepReleases <= 0 {
		opts.KeepReleases = 5
	}
	if opts.AssetCarryover <= 0 {
		opts.AssetCarryover = 14 * 24 * time.Hour
	}
	if opts.SelfExitDelay <= 0 {
		opts.SelfExitDelay = 500 * time.Millisecond
	}
	log := opts.Logger
	if log == nil {
		log = slog.Default()
	}
	return &Manager{
		opts:   opts,
		log:    log.With("component", "release"),
		subs:   map[string]map[int]chan store.DeployRun{},
		latest: map[string]store.DeployRun{},
	}, nil
}

// Wait blocks until every background deploy, rollback and self-update has
// finished.
func (m *Manager) Wait() { m.wg.Wait() }

func (m *Manager) releasesDir() string { return filepath.Join(m.opts.RootDir, "releases") }
func (m *Manager) stagingDir() string  { return filepath.Join(m.opts.RootDir, ".staging") }
func (m *Manager) currentLink() string { return filepath.Join(m.opts.RootDir, "current") }

// previousLink is written after each deploy and rollback, so "previous" is
// the release that was live before, even when names would say otherwise.
func (m *Manager) previousLink() string { return filepath.Join(m.opts.RootDir, "previous") }

// layout is the release directories, newest first by name, with the current
// and previous release names ("" when there is none).
type layout struct {
	names    []string
	current  string
	previous string
}

func (l layout) has(name string) bool {
	for _, n := range l.names {
		if n == name {
			return true
		}
	}
	return false
}

func (m *Manager) readLayout() (layout, error) {
	names, err := releaseDirNames(m.releasesDir())
	if err != nil {
		return layout{}, err
	}
	l := layout{names: names}
	l.current = m.linkedRelease(m.currentLink())
	if prev := m.linkedRelease(m.previousLink()); prev != "" && prev != l.current && l.has(prev) {
		l.previous = prev
		return l, nil
	}
	// No (usable) previous link: the next older release by name.
	for i, n := range names {
		if n == l.current && i+1 < len(names) {
			l.previous = names[i+1]
			break
		}
	}
	return l, nil
}

// linkedRelease returns the release name a symlink points at, or "".
func (m *Manager) linkedRelease(link string) string {
	target, err := os.Readlink(link)
	if err != nil {
		return ""
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(filepath.Dir(link), target)
	}
	target = filepath.Clean(target)
	if filepath.Dir(target) != filepath.Clean(m.releasesDir()) {
		return ""
	}
	return filepath.Base(target)
}

// readManifest reads a release's release-manifest.json.
func readManifest(releaseDir string) (*Manifest, error) {
	data, err := os.ReadFile(filepath.Join(releaseDir, ManifestFile))
	if err != nil {
		return nil, err
	}
	var mf Manifest
	if err := json.Unmarshal(data, &mf); err != nil {
		return nil, fmt.Errorf("%s: %w", ManifestFile, err)
	}
	return &mf, nil
}

// releaseVersion is the manifest's version, or "" for a release built on
// the VM by the old deploy.sh.
func (m *Manager) releaseVersion(name string) string {
	if name == "" {
		return ""
	}
	mf, err := readManifest(filepath.Join(m.releasesDir(), name))
	if err != nil {
		return ""
	}
	return mf.Version
}

// normalizeVersion turns "v0.4.0", "0.4.0" or (with ops) "ops/v0.4.0" into
// "0.4.0".
func normalizeVersion(v string, ops bool) (string, error) {
	bare := strings.TrimSpace(v)
	if ops {
		bare = strings.TrimPrefix(bare, "ops/")
	}
	bare = strings.TrimPrefix(bare, "v")
	if !versionPattern.MatchString(bare) {
		return "", fmt.Errorf("%w: %q is not a release version such as v1.2.3", ErrInvalid, v)
	}
	return bare, nil
}

// PonderAssetName is the legacy monolithic Ponder Chat tarball for version on linux-x64.
func PonderAssetName(version string) string {
	return fmt.Sprintf("ponder-chat-%s-linux-x64.tar.gz", version)
}

// PonderServerAssetName is the server layer archive for a layered release on linux-x64.
func PonderServerAssetName(version string) string {
	return fmt.Sprintf("ponder-chat-server-%s-linux-x64.tar.zst", version)
}

// OpsAssetName is the ponder-ops archive GoReleaser builds for goarch.
func OpsAssetName(version, goarch string) string {
	return fmt.Sprintf("ponder-ops-%s-linux-%s.tar.gz", version, goarch)
}

// ChecksumsAsset is the sha256sum file attached to every release.
const ChecksumsAsset = "checksums.txt"

func newSteps(names []string) []store.DeployStep {
	steps := make([]store.DeployStep, len(names))
	for i, n := range names {
		steps[i] = store.DeployStep{Name: n, Status: store.StepPending}
	}
	return steps
}
