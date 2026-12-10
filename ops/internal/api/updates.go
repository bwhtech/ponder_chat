package api

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/release"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
)

// UpdateChecker caches which newer Ponder Chat and ponder-ops releases
// exist. Get never waits for GitHub: it returns the cached answer and, when
// that is stale, refreshes it in the background. GET /api/releases feeds it
// too (Observe).
type UpdateChecker struct {
	list       func(ctx context.Context) (*release.ReleaseList, error)
	opsVersion string

	// TTL is how long an answer is fresh; default 30 minutes.
	TTL time.Duration
	// RetryAfter is how soon a failed check is retried; default 5 minutes.
	RetryAfter time.Duration
	// Timeout bounds one background check; default 30 seconds.
	Timeout time.Duration
	Now     func() time.Time

	mu         sync.Mutex
	info       sysinfo.UpdateInfo
	freshUntil time.Time
	refreshing bool
	wg         sync.WaitGroup
}

// NewUpdateChecker checks with list (release.Manager.ListReleases) and
// compares ponder-ops releases with opsVersion.
func NewUpdateChecker(list func(ctx context.Context) (*release.ReleaseList, error), opsVersion string) *UpdateChecker {
	return &UpdateChecker{list: list, opsVersion: opsVersion}
}

func (c *UpdateChecker) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// Get implements UpdateSource.
func (c *UpdateChecker) Get() sysinfo.UpdateInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.refreshing && !c.now().Before(c.freshUntil) {
		c.refreshing = true
		c.wg.Add(1)
		go func() {
			defer c.wg.Done()
			timeout := c.Timeout
			if timeout <= 0 {
				timeout = 30 * time.Second
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			c.Refresh(ctx)
		}()
	}
	return c.info
}

// Wait blocks until a running background check is done.
func (c *UpdateChecker) Wait() { c.wg.Wait() }

// Refresh checks GitHub now and waits for the answer.
func (c *UpdateChecker) Refresh(ctx context.Context) {
	list, err := c.list(ctx)
	if err != nil {
		c.failed()
		return
	}
	c.Observe(list)
}

// Observe updates the cache from a release list. A list with a GitHub error
// retries sooner; when it includes cached releases (GitHubSyncedAt != nil)
// those still feed the update indicator, otherwise the previous answer is kept.
func (c *UpdateChecker) Observe(list *release.ReleaseList) {
	if list == nil {
		c.failed()
		return
	}
	if list.GitHubError != "" {
		if list.GitHubSyncedAt != nil {
			info := sysinfo.UpdateInfo{
				PonderChat: newestAfter(list.PonderReleases, list.CurrentVersion),
				PonderOps:  newestAfter(list.OpsReleases, c.opsVersion),
			}
			c.mu.Lock()
			c.info = info
			c.mu.Unlock()
		}
		c.failed()
		return
	}
	info := sysinfo.UpdateInfo{
		PonderChat: newestAfter(list.PonderReleases, list.CurrentVersion),
		PonderOps:  newestAfter(list.OpsReleases, c.opsVersion),
	}
	ttl := c.TTL
	if ttl <= 0 {
		ttl = 30 * time.Minute
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.info = info
	c.freshUntil = c.now().Add(ttl)
	c.refreshing = false
}

func (c *UpdateChecker) failed() {
	retry := c.RetryAfter
	if retry <= 0 {
		retry = 5 * time.Minute
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.freshUntil = c.now().Add(retry)
	c.refreshing = false
}

// newestAfter returns the tag of the newest installable, non-prerelease
// release newer than current, or "" (also when current is not a version,
// such as "dev").
func newestAfter(releases []release.ReleaseInfo, current string) string {
	cur, ok := parseVersion(current)
	if !ok {
		return ""
	}
	best, bestTag := cur, ""
	for _, r := range releases {
		if r.Prerelease || !r.HasAsset {
			continue
		}
		v, ok := parseVersion(r.Version)
		if ok && compareVersions(v, best) > 0 {
			best, bestTag = v, r.Tag
		}
	}
	return bestTag
}

type semver struct {
	nums [3]int
	pre  string
}

// parseVersion reads "1.2.3", "v1.2.3", "ops/v1.2.3" or "1.2.3-rc.1".
func parseVersion(s string) (semver, bool) {
	s = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(s), "ops/"), "v")
	core, pre, _ := strings.Cut(s, "-")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return semver{}, false
	}
	var v semver
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return semver{}, false
		}
		v.nums[i] = n
	}
	v.pre = pre
	return v, true
}

func compareVersions(a, b semver) int {
	for i := range a.nums {
		if a.nums[i] != b.nums[i] {
			if a.nums[i] > b.nums[i] {
				return 1
			}
			return -1
		}
	}
	switch {
	case a.pre == b.pre:
		return 0
	case a.pre == "":
		return 1
	case b.pre == "":
		return -1
	case a.pre > b.pre:
		return 1
	default:
		return -1
	}
}
