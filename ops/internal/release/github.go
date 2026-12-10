package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrGitHubAuth means GitHub refused the token (401, or 403 without a rate
// limit): it expired, was revoked or lacks access to the repo. The sentinel
// and the console flag it so the operator replaces github.token.
var ErrGitHubAuth = errors.New("github: token rejected (expired, revoked or no access to the repo)")

// ErrGitHubRateLimit means GitHub answered 403/429 with no requests left.
var ErrGitHubRateLimit = errors.New("github: API rate limit reached")

// ErrReleaseNotFound means no published GitHub Release has the tag.
var ErrReleaseNotFound = errors.New("github: release not found")

// GitHubAsset is one file attached to a GitHub Release.
type GitHubAsset struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	// APIURL serves the bytes with Accept: application/octet-stream, which also
	// works for private repos.
	APIURL      string `json:"url"`
	DownloadURL string `json:"browser_download_url"`
}

// GitHubRelease is one GitHub Release, as the REST API returns it.
type GitHubRelease struct {
	TagName     string        `json:"tag_name"`
	Name        string        `json:"name"`
	Body        string        `json:"body"`
	Draft       bool          `json:"draft"`
	Prerelease  bool          `json:"prerelease"`
	PublishedAt time.Time     `json:"published_at"`
	HTMLURL     string        `json:"html_url"`
	Assets      []GitHubAsset `json:"assets"`
}

// Asset returns the asset called name, if the release has it.
func (r GitHubRelease) Asset(name string) (GitHubAsset, bool) {
	for _, a := range r.Assets {
		if a.Name == name {
			return a, true
		}
	}
	return GitHubAsset{}, false
}

// GitHubClient reads the repo's GitHub Releases.
type GitHubClient interface {
	// ListReleases returns published releases (Ponder Chat `v*` and
	// ponder-ops `ops/v*`), newest first. Drafts are left out.
	ListReleases(ctx context.Context) ([]GitHubRelease, error)
	// ReleaseByTag returns the published release with tag, or ErrReleaseNotFound.
	ReleaseByTag(ctx context.Context, tag string) (*GitHubRelease, error)
	// DownloadAsset streams the asset's bytes into w.
	DownloadAsset(ctx context.Context, asset GitHubAsset, w io.Writer) error
}

type cachedReleasePage struct {
	etag     string
	releases []GitHubRelease
}

// HTTPGitHub is the GitHub REST API client.
type HTTPGitHub struct {
	// BaseURL defaults to https://api.github.com.
	BaseURL string
	// Repo is "owner/name".
	Repo string
	// Token is optional; it is sent as "Authorization: Bearer <token>".
	Token string
	HTTP  *http.Client
	Now   func() time.Time

	// mu guards pages, which caches ListReleases responses by ETag so
	// conditional 304 Not Modified replies cost zero GitHub rate-limit quota.
	mu    sync.Mutex
	pages map[int]cachedReleasePage
}

// NewGitHubClient returns a client for repo ("owner/name"). An empty token
// reads public repos only, at a lower rate limit.
func NewGitHubClient(repo, token string) *HTTPGitHub {
	return &HTTPGitHub{
		BaseURL: "https://api.github.com",
		Repo:    repo,
		Token:   token,
		HTTP:    &http.Client{Timeout: 10 * time.Minute},
	}
}

const githubPageSize = 100

// githubMaxPages bounds the listing: 500 releases is far more than needed.
const githubMaxPages = 5

// ListReleases implements GitHubClient. It caches each page's ETag and sends
// If-None-Match so unchanged 304 Not Modified replies do not consume GitHub's
// REST API rate limit.
func (g *HTTPGitHub) ListReleases(ctx context.Context) ([]GitHubRelease, error) {
	var all []GitHubRelease
	for page := 1; page <= githubMaxPages; page++ {
		url := fmt.Sprintf("%s/repos/%s/releases?per_page=%d&page=%d",
			strings.TrimRight(g.base(), "/"), g.Repo, githubPageSize, page)
		batch, err := g.getReleasesPage(ctx, page, url)
		if err != nil {
			return nil, err
		}
		for _, r := range batch {
			if !r.Draft {
				all = append(all, r)
			}
		}
		if len(batch) < githubPageSize {
			break
		}
	}
	return all, nil
}

func (g *HTTPGitHub) getReleasesPage(ctx context.Context, page int, url string) ([]GitHubRelease, error) {
	g.mu.Lock()
	cached, hasCached := g.pages[page]
	g.mu.Unlock()

	resp, err := g.do(ctx, url, "application/vnd.github+json", cached.etag)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotModified && hasCached {
		return append([]GitHubRelease(nil), cached.releases...), nil
	}

	var batch []GitHubRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&batch); err != nil {
		return nil, fmt.Errorf("github: decode %s: %w", url, err)
	}
	if etag := strings.TrimSpace(resp.Header.Get("ETag")); etag != "" {
		g.mu.Lock()
		if g.pages == nil {
			g.pages = map[int]cachedReleasePage{}
		}
		g.pages[page] = cachedReleasePage{
			etag:     etag,
			releases: append([]GitHubRelease(nil), batch...),
		}
		g.mu.Unlock()
	}
	return batch, nil
}

// ReleaseByTag implements GitHubClient. It searches the listing instead of
// GET /releases/tags/{tag}, because `ops/v*` tags hold a slash.
func (g *HTTPGitHub) ReleaseByTag(ctx context.Context, tag string) (*GitHubRelease, error) {
	releases, err := g.ListReleases(ctx)
	if err != nil {
		return nil, err
	}
	for i := range releases {
		if releases[i].TagName == tag {
			return &releases[i], nil
		}
	}
	return nil, fmt.Errorf("%w: %s", ErrReleaseNotFound, tag)
}

// DownloadAsset implements GitHubClient. For public repos without a token,
// browser_download_url is preferred so asset fetches do not consume GitHub's
// unauthenticated REST API rate limit; authenticated requests use the API URL
// (Go drops Authorization when GitHub redirects to its storage host).
func (g *HTTPGitHub) DownloadAsset(ctx context.Context, asset GitHubAsset, w io.Writer) error {
	url, accept := asset.APIURL, "application/octet-stream"
	if g.Token == "" && asset.DownloadURL != "" {
		url, accept = asset.DownloadURL, "*/*"
	} else if url == "" {
		url, accept = asset.DownloadURL, "*/*"
	}
	if url == "" {
		return fmt.Errorf("github: asset %s has no download URL", asset.Name)
	}
	resp, err := g.do(ctx, url, accept, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if _, err := io.Copy(w, resp.Body); err != nil {
		return fmt.Errorf("github: download %s: %w", asset.Name, err)
	}
	return nil
}

func (g *HTTPGitHub) base() string {
	if g.BaseURL == "" {
		return "https://api.github.com"
	}
	return g.BaseURL
}

// do sends a GET and returns the response on 2xx (or 304 when ifNoneMatch was
// sent); the caller closes it.
func (g *HTTPGitHub) do(ctx context.Context, url, accept, ifNoneMatch string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("github: %w", err)
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", "ponder-ops")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	if g.Token != "" {
		req.Header.Set("Authorization", "Bearer "+g.Token)
	}
	client := g.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("github: %w", err)
	}
	if (resp.StatusCode >= 200 && resp.StatusCode < 300) || (ifNoneMatch != "" && resp.StatusCode == http.StatusNotModified) {
		return resp, nil
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	detail := strings.TrimSpace(string(body))
	switch {
	case (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests) &&
		resp.Header.Get("X-RateLimit-Remaining") == "0":
		now := time.Now
		if g.Now != nil {
			now = g.Now
		}
		if reset := formatRateLimitReset(resp.Header.Get("X-RateLimit-Reset"), now()); reset != "" {
			return nil, fmt.Errorf("%w (%s)", ErrGitHubRateLimit, reset)
		}
		return nil, ErrGitHubRateLimit
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, fmt.Errorf("%w: HTTP %d %s", ErrGitHubAuth, resp.StatusCode, detail)
	case resp.StatusCode == http.StatusNotFound:
		return nil, fmt.Errorf("github: GET %s: HTTP 404 (no such repo, or it is private and the token cannot see it)", url)
	default:
		return nil, fmt.Errorf("github: GET %s: HTTP %d %s", url, resp.StatusCode, detail)
	}
}

func formatRateLimitReset(raw string, now time.Time) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	ts, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || ts <= 0 {
		return "resets at " + raw
	}
	resetAt := time.Unix(ts, 0).UTC()
	clock := resetAt.Format("15:04 UTC")
	rem := resetAt.Sub(now)
	switch {
	case rem >= time.Minute:
		mins := int(rem.Round(time.Minute) / time.Minute)
		if mins < 1 {
			mins = 1
		}
		if mins >= 60 {
			hours, remMins := mins/60, mins%60
			if remMins == 0 {
				return fmt.Sprintf("resets in %dh at %s", hours, clock)
			}
			return fmt.Sprintf("resets in %dh %dm at %s", hours, remMins, clock)
		}
		return fmt.Sprintf("resets in %dm at %s", mins, clock)
	case rem > 0:
		return fmt.Sprintf("resets in <1m at %s", clock)
	default:
		return fmt.Sprintf("resets at %s", clock)
	}
}
