package release

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// InstalledRelease is one directory under <root_dir>/releases.
type InstalledRelease struct {
	Name string `json:"name"`
	// Version comes from release-manifest.json; "" for releases built on the VM.
	Version  string `json:"version"`
	Current  bool   `json:"current"`
	Previous bool   `json:"previous"`
	Path     string `json:"path"`
}

// ReleaseInfo is one GitHub Release offered for install.
type ReleaseInfo struct {
	Tag         string    `json:"tag"`
	Version     string    `json:"version"`
	Name        string    `json:"name"`
	Body        string    `json:"body"`
	PublishedAt time.Time `json:"publishedAt"`
	URL         string    `json:"url"`
	Prerelease  bool      `json:"prerelease"`
	// HasAsset is true when the tarball for this host and checksums.txt are attached.
	HasAsset  bool   `json:"hasAsset"`
	AssetName string `json:"assetName"`
}

// ReleaseList is GET /api/releases.
type ReleaseList struct {
	CurrentVersion    string `json:"currentVersion"`
	CurrentReleaseDir string `json:"currentReleaseDir"`
	// ActiveRuns is nil when Ponder Chat is down or could not count its runs.
	ActiveRuns      *int               `json:"activeRuns"`
	Draining        bool               `json:"draining"`
	PonderReachable bool               `json:"ponderReachable"`
	PonderError     string             `json:"ponderError,omitempty"`
	Installed       []InstalledRelease `json:"installed"`
	PonderReleases  []ReleaseInfo      `json:"ponderReleases"`
	OpsReleases     []ReleaseInfo      `json:"opsReleases"`
	// GitHubError is set when GitHub could not be read; installed releases
	// and any previously synced GitHub releases are still listed.
	GitHubError string `json:"githubError,omitempty"`
	// GitHubAuthFailed is true when GitHub rejected the token (ErrGitHubAuth).
	GitHubAuthFailed bool `json:"githubAuthFailed,omitempty"`
	// GitHubSyncedAt is when PonderReleases and OpsReleases were last synced
	// from GitHub (present on live fetches and on cached fallbacks).
	GitHubSyncedAt *time.Time `json:"githubSyncedAt,omitempty"`
}

// ListReleases returns the installed releases, the GitHub Releases on offer
// and Ponder Chat's drain state. GitHub or Ponder Chat being down is
// reported in the result, not as an error.
func (m *Manager) ListReleases(ctx context.Context) (*ReleaseList, error) {
	l, err := m.readLayout()
	if err != nil {
		return nil, err
	}
	list := &ReleaseList{
		Installed:      []InstalledRelease{},
		PonderReleases: []ReleaseInfo{},
		OpsReleases:    []ReleaseInfo{},
	}
	for _, name := range l.names {
		dir := filepath.Join(m.releasesDir(), name)
		r := InstalledRelease{
			Name:     name,
			Version:  m.releaseVersion(name),
			Current:  name == l.current,
			Previous: name == l.previous,
			Path:     dir,
		}
		if r.Current {
			list.CurrentVersion, list.CurrentReleaseDir = r.Version, dir
		}
		list.Installed = append(list.Installed, r)
	}

	if status, err := m.opts.Ponder.Status(ctx); err != nil {
		list.PonderError = err.Error()
	} else {
		list.PonderReachable = true
		list.ActiveRuns, list.Draining = status.ActiveRuns, status.Draining
		if list.CurrentVersion == "" {
			list.CurrentVersion = status.Version
		}
	}

	releases, err := m.opts.GitHub.ListReleases(ctx)
	if err != nil {
		list.GitHubError = err.Error()
		list.GitHubAuthFailed = errors.Is(err, ErrGitHubAuth)
		if cached, syncedAt, ok := m.loadReleaseCache(ctx); ok {
			list.GitHubSyncedAt = &syncedAt
			m.populateReleases(list, cached)
		}
		return list, nil
	}
	syncedAt := m.saveReleaseCache(ctx, releases)
	list.GitHubSyncedAt = &syncedAt
	m.populateReleases(list, releases)
	return list, nil
}

func (m *Manager) populateReleases(list *ReleaseList, releases []GitHubRelease) {
	for _, r := range releases {
		switch {
		case strings.HasPrefix(r.TagName, "ops/v"):
			if v, err := normalizeVersion(r.TagName, true); err == nil {
				list.OpsReleases = append(list.OpsReleases, releaseInfo(r, v, OpsAssetName(v, m.opts.HostArch)))
			}
		case strings.HasPrefix(r.TagName, "v"):
			if v, err := normalizeVersion(r.TagName, false); err == nil {
				list.PonderReleases = append(list.PonderReleases, ponderReleaseInfo(r, v))
			}
		}
	}
}

func (m *Manager) saveReleaseCache(ctx context.Context, releases []GitHubRelease) time.Time {
	syncedAt := m.opts.Now().UTC()
	cloned := append([]GitHubRelease(nil), releases...)
	m.mu.Lock()
	m.cachedReleases = cloned
	m.cachedAt = syncedAt
	m.cacheLoaded = true
	m.mu.Unlock()

	raw, err := json.Marshal(cloned)
	if err != nil {
		m.log.Warn("marshal github release cache", "err", err)
		return syncedAt
	}
	if err := m.opts.Store.SaveGitHubReleases(ctx, raw, syncedAt); err != nil {
		m.log.Warn("save github release cache", "err", err)
	}
	return syncedAt
}

func (m *Manager) loadReleaseCache(ctx context.Context) ([]GitHubRelease, time.Time, bool) {
	m.mu.Lock()
	if m.cacheLoaded {
		if m.cachedAt.IsZero() {
			m.mu.Unlock()
			return nil, time.Time{}, false
		}
		cloned := append([]GitHubRelease(nil), m.cachedReleases...)
		syncedAt := m.cachedAt
		m.mu.Unlock()
		return cloned, syncedAt, true
	}
	m.mu.Unlock()

	raw, syncedAt, err := m.opts.Store.LoadGitHubReleases(ctx)
	if errors.Is(err, store.ErrNotFound) {
		m.mu.Lock()
		if !m.cacheLoaded {
			m.cacheLoaded = true
		}
		m.mu.Unlock()
		return nil, time.Time{}, false
	}
	if err != nil {
		m.log.Warn("load github release cache", "err", err)
		return nil, time.Time{}, false
	}
	var releases []GitHubRelease
	if err := json.Unmarshal(raw, &releases); err != nil {
		m.log.Warn("decode github release cache", "err", err)
		return nil, time.Time{}, false
	}

	m.mu.Lock()
	if !m.cacheLoaded {
		m.cachedReleases = releases
		m.cachedAt = syncedAt
		m.cacheLoaded = true
	}
	if m.cachedAt.IsZero() {
		m.mu.Unlock()
		return nil, time.Time{}, false
	}
	cloned := append([]GitHubRelease(nil), m.cachedReleases...)
	outTime := m.cachedAt
	m.mu.Unlock()
	return cloned, outTime, true
}

// releaseByTag queries GitHub for tag and falls back to the last synced release
// cache on transient or rate-limit errors so deploys and self-updates can still
// download public release assets directly.
func (m *Manager) releaseByTag(ctx context.Context, tag string) (*GitHubRelease, error) {
	rel, err := m.opts.GitHub.ReleaseByTag(ctx, tag)
	if err == nil {
		return rel, nil
	}
	if errors.Is(err, ErrReleaseNotFound) {
		return nil, err
	}
	cached, _, ok := m.loadReleaseCache(ctx)
	if !ok {
		return nil, err
	}
	for i := range cached {
		if cached[i].TagName == tag {
			m.log.Warn("using cached github release metadata", "tag", tag, "err", err)
			found := cached[i]
			return &found, nil
		}
	}
	return nil, err
}

func ponderReleaseInfo(r GitHubRelease, version string) ReleaseInfo {
	_, hasChecksums := r.Asset(ChecksumsAsset)
	serverName := PonderServerAssetName(version)
	_, hasManifest := r.Asset(ManifestFile)
	_, hasServer := r.Asset(serverName)
	if hasManifest && hasServer {
		return ReleaseInfo{
			Tag:         r.TagName,
			Version:     version,
			Name:        r.Name,
			Body:        r.Body,
			PublishedAt: r.PublishedAt,
			URL:         r.HTMLURL,
			Prerelease:  r.Prerelease,
			HasAsset:    hasChecksums,
			AssetName:   serverName,
		}
	}
	return releaseInfo(r, version, PonderAssetName(version))
}

func releaseInfo(r GitHubRelease, version, assetName string) ReleaseInfo {
	_, hasTarball := r.Asset(assetName)
	_, hasChecksums := r.Asset(ChecksumsAsset)
	return ReleaseInfo{
		Tag:         r.TagName,
		Version:     version,
		Name:        r.Name,
		Body:        r.Body,
		PublishedAt: r.PublishedAt,
		URL:         r.HTMLURL,
		Prerelease:  r.Prerelease,
		HasAsset:    hasTarball && hasChecksums,
		AssetName:   assetName,
	}
}
