package release

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestGitHubListReleasesUsesETagCache(t *testing.T) {
	var (
		mu       sync.Mutex
		etag     = `W/"v1"`
		releases = []GitHubRelease{{TagName: "v1.3.0"}}
		hits200  int
		hits304  int
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("If-None-Match") == etag {
			hits304++
			w.WriteHeader(http.StatusNotModified)
			return
		}
		hits200++
		w.Header().Set("ETag", etag)
		_ = json.NewEncoder(w).Encode(releases)
	}))
	defer srv.Close()

	c := NewGitHubClient("bwhtech/ponder_chat", "")
	c.BaseURL = srv.URL

	got1, err := c.ListReleases(context.Background())
	if err != nil || len(got1) != 1 || got1[0].TagName != "v1.3.0" {
		t.Fatalf("first ListReleases = %+v, %v", got1, err)
	}
	// Second call sends If-None-Match and reuses cached response on 304.
	got2, err := c.ListReleases(context.Background())
	if err != nil || len(got2) != 1 || got2[0].TagName != "v1.3.0" {
		t.Fatalf("second ListReleases = %+v, %v", got2, err)
	}
	// New release published: server returns 200 with a new ETag.
	mu.Lock()
	etag = `W/"v2"`
	releases = []GitHubRelease{{TagName: "v1.3.1"}, {TagName: "v1.3.0"}}
	mu.Unlock()

	got3, err := c.ListReleases(context.Background())
	if err != nil || len(got3) != 2 || got3[0].TagName != "v1.3.1" {
		t.Fatalf("third ListReleases = %+v, %v", got3, err)
	}
	if hits200 != 2 || hits304 != 1 {
		t.Errorf("hits200=%d hits304=%d, want 2 and 1", hits200, hits304)
	}
}

func TestGitHubDownloadAssetPrefersDownloadURLWithoutToken(t *testing.T) {
	var seenPath, seenAccept, seenAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenAccept = r.Header.Get("Accept")
		seenAuth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte("payload"))
	}))
	defer srv.Close()

	asset := GitHubAsset{
		Name:        "checksums.txt",
		APIURL:      srv.URL + "/api/assets/1",
		DownloadURL: srv.URL + "/releases/download/v1.3.1/checksums.txt",
	}

	// Public repo (no token): uses DownloadURL so REST API rate limit is untouched.
	pub := NewGitHubClient("bwhtech/ponder_chat", "")
	var buf bytes.Buffer
	if err := pub.DownloadAsset(context.Background(), asset, &buf); err != nil {
		t.Fatalf("public DownloadAsset: %v", err)
	}
	if seenPath != "/releases/download/v1.3.1/checksums.txt" || seenAccept != "*/*" || seenAuth != "" {
		t.Errorf("public request: path=%q accept=%q auth=%q", seenPath, seenAccept, seenAuth)
	}

	// Private/authenticated repo (with token): uses APIURL with Bearer token.
	priv := NewGitHubClient("bwhtech/ponder_chat", "ghp_secret")
	buf.Reset()
	if err := priv.DownloadAsset(context.Background(), asset, &buf); err != nil {
		t.Fatalf("private DownloadAsset: %v", err)
	}
	if seenPath != "/api/assets/1" || seenAccept != "application/octet-stream" || seenAuth != "Bearer ghp_secret" {
		t.Errorf("private request: path=%q accept=%q auth=%q", seenPath, seenAccept, seenAuth)
	}
}

func TestGitHubRateLimitFormatsResetTime(t *testing.T) {
	now := time.Date(2026, 12, 10, 7, 6, 0, 0, time.UTC)
	resetAt := now.Add(28 * time.Minute)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-RateLimit-Remaining", "0")
		w.Header().Set("X-RateLimit-Reset", strconv.FormatInt(resetAt.Unix(), 10))
		http.Error(w, `{"message":"API rate limit exceeded"}`, http.StatusForbidden)
	}))
	defer srv.Close()

	c := NewGitHubClient("bwhtech/ponder_chat", "")
	c.BaseURL = srv.URL
	c.Now = func() time.Time { return now }

	_, err := c.ListReleases(context.Background())
	if !errors.Is(err, ErrGitHubRateLimit) {
		t.Fatalf("err = %v, want ErrGitHubRateLimit", err)
	}
	want := "resets in 28m at 07:34 UTC"
	if !strings.Contains(err.Error(), want) {
		t.Errorf("err = %q, want substring %q", err.Error(), want)
	}

	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"sub-minute", strconv.FormatInt(now.Add(25*time.Second).Unix(), 10), "resets in <1m at 07:06 UTC"},
		{"hours and minutes", strconv.FormatInt(now.Add(65*time.Minute).Unix(), 10), "resets in 1h 5m at 08:11 UTC"},
		{"exact hour", strconv.FormatInt(now.Add(2*time.Hour).Unix(), 10), "resets in 2h at 09:06 UTC"},
		{"past timestamp", strconv.FormatInt(now.Add(-time.Minute).Unix(), 10), "resets at 07:05 UTC"},
		{"non-numeric", "soon", "resets at soon"},
		{"empty", "", ""},
	}
	for _, tc := range cases {
		if got := formatRateLimitReset(tc.raw, now); got != tc.want {
			t.Errorf("%s: formatRateLimitReset(%q) = %q, want %q", tc.name, tc.raw, got, tc.want)
		}
	}
}
