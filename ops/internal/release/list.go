package release

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"time"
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
	// are still listed.
	GitHubError string `json:"githubError,omitempty"`
	// GitHubAuthFailed is true when GitHub rejected the token (ErrGitHubAuth).
	GitHubAuthFailed bool `json:"githubAuthFailed,omitempty"`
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
		return list, nil
	}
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
	return list, nil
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
