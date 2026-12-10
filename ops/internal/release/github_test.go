package release

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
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
