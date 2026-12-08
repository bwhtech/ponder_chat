package api

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
	"github.com/bwhtech/ponder_chat/ops/internal/backup"
	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/logs"
	"github.com/bwhtech/ponder_chat/ops/internal/release"
	"github.com/bwhtech/ponder_chat/ops/internal/sentinel"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
)

const apiToken = "pops_api-test"

// ---- fakes ----

type fakeOverview struct {
	mu      sync.Mutex
	updates sysinfo.UpdateInfo
	err     error
}

func (f *fakeOverview) Overview(_ context.Context, _ sysinfo.OverviewStore, opsVersion string, updates sysinfo.UpdateInfo) (*sysinfo.OverviewSnapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.updates = updates
	if f.err != nil {
		return nil, f.err
	}
	return &sysinfo.OverviewSnapshot{
		Instance: config.PublicInstance{ID: "acme"},
		Versions: sysinfo.Versions{PonderChat: "0.4.0", PonderOps: opsVersion, PonderChatUpdateAvailable: updates.PonderChat},
		Checks:   []store.SentinelCheck{},
	}, nil
}

type fakeBackups struct {
	local *backup.Manager // real LocalDumpPath
	inv   *backup.BackupInventory

	runErr     error
	runVersion string
	restoreErr error
	source     string
	presignErr error
}

func (f *fakeBackups) ListBackups(context.Context) (*backup.BackupInventory, error) {
	return f.inv, nil
}

func (f *fakeBackups) StartRun(_ context.Context, trigger, version string) (*store.BackupRun, error) {
	if f.runErr != nil {
		return nil, f.runErr
	}
	f.runVersion = version
	return &store.BackupRun{ID: "b1", Trigger: trigger, Status: store.StatusRunning, ReleaseVersion: version}, nil
}

func (f *fakeBackups) StartRestoreTest(_ context.Context, source string) (*store.RestoreTest, error) {
	if f.restoreErr != nil {
		return nil, f.restoreErr
	}
	f.source = source
	return &store.RestoreTest{ID: "r1", BackupSource: source, Status: store.StatusRunning}, nil
}

func (f *fakeBackups) PresignDownload(_ context.Context, key string) (string, time.Time, error) {
	if f.presignErr != nil {
		return "", time.Time{}, f.presignErr
	}
	return "https://s3.example/" + key + "?sig=1", time.Date(2026, 12, 7, 10, 5, 0, 0, time.UTC), nil
}

func (f *fakeBackups) LocalDumpPath(name string) (string, error) { return f.local.LocalDumpPath(name) }

type fakeReleases struct {
	mu        sync.Mutex
	list      *release.ReleaseList
	err       error
	actor     string
	deployReq release.DeployRequest
	rollback  string
	warnedFor string
	version   string
	subs      map[string]chan store.DeployRun
}

func (f *fakeReleases) ListReleases(context.Context) (*release.ReleaseList, error) {
	return f.list, nil
}

func (f *fakeReleases) StartDeploy(_ context.Context, actor string, req release.DeployRequest) (*store.DeployRun, error) {
	if f.err != nil {
		return nil, f.err
	}
	f.actor, f.deployReq = actor, req
	return &store.DeployRun{ID: "d1", Actor: actor, ToVersion: req.Version, Status: store.StatusRunning}, nil
}

func (f *fakeReleases) Rollback(_ context.Context, actor, name string) (*store.DeployRun, error) {
	if f.err != nil {
		return nil, f.err
	}
	f.actor, f.rollback = actor, name
	return &store.DeployRun{ID: "d2", Actor: actor, ToVersion: "0.3.0", Status: store.StatusRunning}, nil
}

func (f *fakeReleases) MigrationWarning(_ context.Context, name string) string {
	f.warnedFor = name
	return "Rolling back changes the code only (" + name + ")."
}

func (f *fakeReleases) SelfUpdate(_ context.Context, actor, version string) (*store.DeployRun, error) {
	if f.err != nil {
		return nil, f.err
	}
	f.actor, f.version = actor, version
	return &store.DeployRun{ID: "d3", Actor: actor, Target: store.TargetPonderOps, ToVersion: version, Status: store.StatusRunning}, nil
}

func (f *fakeReleases) Subscribe(id string) (<-chan store.DeployRun, func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ch, ok := f.subs[id]
	if !ok {
		ch = make(chan store.DeployRun)
		close(ch)
	}
	return ch, func() {}
}

type fakeAlerts struct{ actor string }

func (f *fakeAlerts) SendTestAlert(_ context.Context, actor string) (sentinel.TestAlertResult, error) {
	f.actor = actor
	return sentinel.TestAlertResult{OK: true, Notified: true, Message: "Test alert sent."}, nil
}

// fakeLogs validates like journalctl's Args and streams what tests send.
type fakeLogs struct {
	mu      sync.Mutex
	opts    logs.StreamOptions
	entries chan logs.LogEntry
	stopped chan struct{}
}

func (f *fakeLogs) Stream(ctx context.Context, opts logs.StreamOptions) (<-chan logs.LogEntry, error) {
	if _, err := logs.Args(opts); err != nil {
		return nil, err
	}
	f.mu.Lock()
	f.opts = opts
	f.mu.Unlock()
	out := make(chan logs.LogEntry)
	go func() {
		defer close(out)
		defer close(f.stopped)
		for {
			select {
			case <-ctx.Done():
				return
			case e, ok := <-f.entries:
				if !ok {
					return
				}
				select {
				case out <- e:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return out, nil
}

func (f *fakeLogs) got() logs.StreamOptions {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.opts
}

type brokenStore struct{ *store.Store }

func (brokenStore) Ping(context.Context) error { return errors.New("disk I/O error") }

// ---- harness ----

type harness struct {
	h        *Handler
	st       *store.Store
	overview *fakeOverview
	backups  *fakeBackups
	releases *fakeReleases
	alerts   *fakeAlerts
	logs     *fakeLogs
	dumps    string
	updates  *UpdateChecker
}

var consoleFiles = fstest.MapFS{
	"index.html":           {Data: []byte("<!doctype html><title>console</title>")},
	"assets/index-abc.js":  {Data: []byte("console.log(1)")},
	"assets/_chunk-def.js": {Data: []byte("x")},
	"assets/app-123.css":   {Data: []byte("body{}")},
	"favicon.svg":          {Data: []byte("<svg/>")},
}

func init() {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, _ = zw.Write([]byte("console.log(1)"))
	_ = zw.Close()
	consoleFiles["assets/index-abc.js.gz"] = &fstest.MapFile{Data: buf.Bytes()}
}

func newHarness(t *testing.T, mutate ...func(*Deps)) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	dumps := t.TempDir()
	local, err := backup.New(backup.Options{InstanceID: "acme", Store: st, Backup: config.BackupConfig{LocalDir: dumps}})
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.DefaultConfig()
	cfg.Instance.ID = "acme"
	cfg.Auth = config.AuthConfig{Mode: config.AuthModeToken, APITokenHashes: []string{config.HashAPIToken(apiToken)}}
	cfg.GitHub.Token = "ghp_secret"
	a, err := auth.New(cfg.Auth)
	if err != nil {
		t.Fatal(err)
	}
	hs := &harness{
		st:       st,
		overview: &fakeOverview{},
		backups:  &fakeBackups{local: local, inv: &backup.BackupInventory{Tiers: map[string]backup.TierSummary{}, S3Objects: []backup.S3Backup{}}},
		releases: &fakeReleases{list: &release.ReleaseList{CurrentVersion: "0.4.0"}, subs: map[string]chan store.DeployRun{}},
		alerts:   &fakeAlerts{},
		logs:     &fakeLogs{entries: make(chan logs.LogEntry), stopped: make(chan struct{})},
		dumps:    dumps,
	}
	hs.updates = NewUpdateChecker(hs.releases.ListReleases, "ops/v0.1.0")
	d := Deps{
		Auth:          a,
		Config:        &cfg,
		Store:         st,
		Overview:      hs.overview,
		Backups:       hs.backups,
		Releases:      hs.releases,
		Alerts:        hs.alerts,
		Logs:          hs.logs,
		Updates:       hs.updates,
		Version:       "0.1.0",
		PonderVersion: func(context.Context) string { return "0.4.0" },
		WebFS:         consoleFiles,
		KeepAlive:     time.Hour,
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	for _, m := range mutate {
		m(&d)
	}
	if hs.h, err = NewHandler(d); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(hs.updates.Wait)
	return hs
}

func (hs *harness) do(method, path, body string, header ...string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, r)
	req.Header.Set("Authorization", "Bearer "+apiToken)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(header); i += 2 {
		if header[i+1] == "" {
			req.Header.Del(header[i])
		} else {
			req.Header.Set(header[i], header[i+1])
		}
	}
	rec := httptest.NewRecorder()
	hs.h.ServeHTTP(rec, req)
	return rec
}

func (hs *harness) get(path string, header ...string) *httptest.ResponseRecorder {
	return hs.do(http.MethodGet, path, "", header...)
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, body %s", ct, rec.Body)
	}
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("body %q: %v", rec.Body, err)
	}
	return m
}

func wantStatus(t *testing.T, rec *httptest.ResponseRecorder, status int) map[string]any {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d: %s", rec.Code, status, rec.Body)
	}
	return decode(t, rec)
}

// ---- auth, health, routing ----

func TestNewHandlerRequiresDeps(t *testing.T) {
	if _, err := NewHandler(Deps{}); err == nil {
		t.Fatal("empty deps accepted")
	}
}

func TestHealthzIsPublic(t *testing.T) {
	hs := newHarness(t)
	rec := hs.get("/healthz", "Authorization", "")
	if m := wantStatus(t, rec, http.StatusOK); m["ok"] != true || m["version"] != "0.1.0" {
		t.Errorf("healthz = %v", m)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Error("security headers missing")
	}

	hs = newHarness(t, func(d *Deps) { d.Store = brokenStore{d.Store.(*store.Store)} })
	wantStatus(t, hs.get("/healthz", "Authorization", ""), http.StatusServiceUnavailable)
}

func TestEveryRouteNeedsAuth(t *testing.T) {
	hs := newHarness(t)
	for _, route := range []string{
		"GET /api/me", "GET /api/instance", "GET /api/overview", "GET /api/backups", "POST /api/backups/run",
		"POST /api/backups/restore-test", "POST /api/backups/download", "GET /api/backups/local/x.dump",
		"GET /api/releases", "POST /api/releases/deploy", "POST /api/releases/rollback", "POST /api/releases/self-update",
		"GET /api/deploys", "GET /api/deploys/d1/stream", "GET /api/sentinel/events", "POST /api/sentinel/test-alert",
		"GET /api/logs/stream", "GET /api/nope", "GET /", "GET /assets/index-abc.js",
	} {
		method, path, _ := strings.Cut(route, " ")
		rec := hs.do(method, path, "", "Authorization", "")
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s unauthenticated = %d", route, rec.Code)
			continue
		}
		if m := decode(t, rec); m["error"] != "unauthorized" {
			t.Errorf("%s body = %v", route, m)
		}
	}
	// Browsers loading a page in token mode are sent to the login page.
	if rec := hs.get("/backups", "Authorization", "", "Accept", "text/html"); rec.Code != http.StatusSeeOther {
		t.Errorf("page load = %d", rec.Code)
	}
}

func TestMe(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.get("/api/me"), http.StatusOK)
	if m["authMode"] != "token" || !strings.HasPrefix(m["actor"].(string), "token:") {
		t.Errorf("/api/me = %v", m)
	}
}

func TestAPIMissesAreJSON404(t *testing.T) {
	hs := newHarness(t)
	for _, route := range []string{"GET /api/does-not-exist", "GET /api", "POST /api/nope", "GET /api/backups/run", "DELETE /api/releases"} {
		method, path, _ := strings.Cut(route, " ")
		if m := wantStatus(t, hs.do(method, path, ""), http.StatusNotFound); m["error"] != "not found" {
			t.Errorf("%s = %v", route, m)
		}
	}
}

func TestCrossSitePostsAreRefused(t *testing.T) {
	hs := newHarness(t)
	for _, site := range []string{"cross-site", "same-site"} {
		wantStatus(t, hs.do(http.MethodPost, "/api/backups/run", "", "Sec-Fetch-Site", site), http.StatusForbidden)
	}
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/run", "", "Sec-Fetch-Site", "same-origin"), http.StatusAccepted)
	// Reads are fine from anywhere (CORS still keeps the answer away).
	wantStatus(t, hs.get("/api/me", "Sec-Fetch-Site", "cross-site"), http.StatusOK)
}

// ---- overview, instance, sentinel ----

func TestOverviewUsesCachedUpdatesWithoutBlocking(t *testing.T) {
	hs := newHarness(t)
	hs.releases.list = &release.ReleaseList{
		CurrentVersion: "0.4.0",
		PonderReleases: []release.ReleaseInfo{{Tag: "v0.5.0", Version: "0.5.0", HasAsset: true}},
	}
	m := wantStatus(t, hs.get("/api/overview"), http.StatusOK)
	versions := m["versions"].(map[string]any)
	if versions["ponderOps"] != "0.1.0" || versions["ponderChatUpdateAvailable"] != nil {
		t.Errorf("first overview versions = %v", versions)
	}
	hs.updates.Wait() // the background check started by the first call
	m = wantStatus(t, hs.get("/api/overview"), http.StatusOK)
	if got := m["versions"].(map[string]any)["ponderChatUpdateAvailable"]; got != "v0.5.0" {
		t.Errorf("update available = %v", got)
	}
}

func TestOverviewError(t *testing.T) {
	hs := newHarness(t)
	hs.overview.err = errors.New("ops.db locked")
	if m := wantStatus(t, hs.get("/api/overview"), http.StatusInternalServerError); m["error"] != "ops.db locked" {
		t.Errorf("body = %v", m)
	}
}

func TestInstance(t *testing.T) {
	hs := newHarness(t)
	rec := hs.get("/api/instance")
	m := wantStatus(t, rec, http.StatusOK)
	if m["authMode"] != "token" || m["actor"] == "" {
		t.Errorf("instance = %v", m)
	}
	cfg := m["config"].(map[string]any)
	if cfg["instance"].(map[string]any)["id"] != "acme" || cfg["github"].(map[string]any)["tokenConfigured"] != true {
		t.Errorf("config = %v", cfg)
	}
	if strings.Contains(rec.Body.String(), "ghp_secret") {
		t.Error("instance leaks the GitHub token")
	}
	items := m["drChecklist"].([]any)
	var sawEnv, sawSQL bool
	for _, it := range items {
		item := it.(map[string]any)
		if item["id"] == "app-env" && item["critical"] == true && strings.Contains(item["detail"].(string), "PONDER_ENCRYPTION_KEY") {
			sawEnv = true
		}
		if s, _ := item["snippet"].(string); strings.Contains(s, "update thread_runs") && strings.Contains(s, "permanently_fail_jobs") {
			sawSQL = true
		}
	}
	if !sawEnv || !sawSQL {
		t.Errorf("drChecklist = %v", items)
	}
}

func TestSentinelEventsAndTestAlert(t *testing.T) {
	hs := newHarness(t)
	ctx := context.Background()
	m := wantStatus(t, hs.get("/api/sentinel/events"), http.StatusOK)
	if len(m["events"].([]any)) != 0 || len(m["checks"].([]any)) != 0 {
		t.Errorf("empty = %v", m)
	}
	now := time.Now().UTC()
	if err := hs.st.RecordSentinelEvent(ctx, &store.SentinelEvent{CreatedAt: now, CheckKey: "disk", EventType: store.EventAlert, Message: "Disk 91%"}); err != nil {
		t.Fatal(err)
	}
	if err := hs.st.UpsertSentinelCheck(ctx, store.SentinelCheck{CheckKey: "disk", Status: store.CheckFailing, Message: "Disk 91%", CheckedAt: now}); err != nil {
		t.Fatal(err)
	}
	m = wantStatus(t, hs.get("/api/sentinel/events"), http.StatusOK)
	events, checks := m["events"].([]any), m["checks"].([]any)
	if len(events) != 1 || events[0].(map[string]any)["message"] != "Disk 91%" || len(checks) != 1 {
		t.Errorf("events = %v", m)
	}
	wantStatus(t, hs.get("/api/sentinel/events?limit=x"), http.StatusBadRequest)

	m = wantStatus(t, hs.do(http.MethodPost, "/api/sentinel/test-alert", ""), http.StatusOK)
	if m["ok"] != true || m["notified"] != true || m["message"] != "Test alert sent." || !strings.HasPrefix(hs.alerts.actor, "token:") {
		t.Errorf("test alert = %v actor %q", m, hs.alerts.actor)
	}
}

// ---- backups ----

func TestListBackups(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.get("/api/backups"), http.StatusOK)
	if _, ok := m["tiers"]; !ok {
		t.Errorf("backups = %v", m)
	}
}

func TestRunBackup(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.do(http.MethodPost, "/api/backups/run", ""), http.StatusAccepted)
	run := m["run"].(map[string]any)
	if run["trigger"] != "manual" || run["status"] != "running" || hs.backups.runVersion != "0.4.0" {
		t.Errorf("run = %v version %q", run, hs.backups.runVersion)
	}
	hs.backups.runErr = backup.ErrBusy
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/run", ""), http.StatusConflict)
	hs.backups.runErr = errors.New("ops.db: disk full")
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/run", ""), http.StatusInternalServerError)
}

func TestRestoreTest(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", ""), http.StatusAccepted)
	if m["test"].(map[string]any)["status"] != "running" || hs.backups.source != "" {
		t.Errorf("latest = %v", m)
	}
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", `{"source":"ponder_chat-20261206-021500-manual.dump"}`), http.StatusAccepted)
	if hs.backups.source != "ponder_chat-20261206-021500-manual.dump" {
		t.Errorf("source = %q", hs.backups.source)
	}
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", `{"source":`), http.StatusBadRequest)
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", `{"sauce":"x"}`), http.StatusBadRequest)

	hs.backups.restoreErr = fmt.Errorf("%w: bad", backup.ErrInvalidSource)
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", `{"source":"../x"}`), http.StatusBadRequest)
	hs.backups.restoreErr = backup.ErrRestoreBusy
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/restore-test", ""), http.StatusConflict)
}

func writeDump(t *testing.T, dir, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestDownloadLinks(t *testing.T) {
	hs := newHarness(t)
	key := "weekly/acme/ponder_chat-20261206-021500-scheduled.dump.age"
	m := wantStatus(t, hs.do(http.MethodPost, "/api/backups/download", `{"key":"`+key+`"}`), http.StatusOK)
	if m["url"] != "https://s3.example/"+key+"?sig=1" || m["expiresAt"] != "2026-12-07T10:05:00Z" {
		t.Errorf("presign = %v", m)
	}

	writeDump(t, hs.dumps, "ponder_chat-20261206-021500-manual.dump", "PGDMP")
	m = wantStatus(t, hs.do(http.MethodPost, "/api/backups/download", `{"localFilename":"ponder_chat-20261206-021500-manual.dump"}`), http.StatusOK)
	if m["url"] != "/api/backups/local/ponder_chat-20261206-021500-manual.dump" || m["expiresAt"] == "" {
		t.Errorf("local link = %v", m)
	}

	for body, status := range map[string]int{
		``:                                     http.StatusBadRequest,
		`{}`:                                   http.StatusBadRequest,
		`{"key":"a","localFilename":"b"}`:      http.StatusBadRequest,
		`{"localFilename":"../../etc/passwd"}`: http.StatusBadRequest,
		`{"localFilename":"ponder_chat-20261201-021500-manual.dump"}`: http.StatusNotFound,
	} {
		wantStatus(t, hs.do(http.MethodPost, "/api/backups/download", body), status)
	}
	hs.backups.presignErr = fmt.Errorf("%w: nope", backup.ErrForeignKey)
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/download", `{"key":"daily/other/x.dump.age"}`), http.StatusBadRequest)
	hs.backups.presignErr = backup.ErrOffsiteDisabled
	wantStatus(t, hs.do(http.MethodPost, "/api/backups/download", `{"key":"`+key+`"}`), http.StatusBadRequest)
}

func TestLocalDumpStreamAndPathTraversal(t *testing.T) {
	hs := newHarness(t)
	name := "ponder_chat-20261206-021500-manual.dump"
	writeDump(t, hs.dumps, name, "PGDMP custom archive")
	writeDump(t, hs.dumps, "notes.txt", "secret notes")
	outside := filepath.Join(t.TempDir(), "passwd")
	writeDump(t, filepath.Dir(outside), "passwd", "root:x:0:0")
	if err := os.Symlink(outside, filepath.Join(hs.dumps, "ponder_chat-20261207-021500-manual.dump")); err != nil {
		t.Fatal(err)
	}

	rec := hs.get("/api/backups/local/" + name)
	if rec.Code != http.StatusOK || rec.Body.String() != "PGDMP custom archive" {
		t.Fatalf("download = %d %q", rec.Code, rec.Body)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="`+name+`"` {
		t.Errorf("Content-Disposition = %q", got)
	}
	if rec.Header().Get("Content-Type") != "application/octet-stream" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("headers = %v", rec.Header())
	}

	for _, path := range []string{
		"/api/backups/local/..%2F..%2F..%2Fetc%2Fpasswd",
		"/api/backups/local/..%2Fponder_chat-20261206-021500-manual.dump",
		"/api/backups/local/notes.txt",
		"/api/backups/local/ponder_chat-20261207-021500-manual.dump", // symlink out of local_dir
		"/api/backups/local/%2Fetc%2Fpasswd",
	} {
		rec := hs.get(path)
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusNotFound {
			t.Errorf("%s = %d", path, rec.Code)
		}
		if strings.Contains(rec.Body.String(), "root:x") || strings.Contains(rec.Body.String(), "secret notes") {
			t.Errorf("%s leaked a file", path)
		}
		decode(t, rec)
	}
	wantStatus(t, hs.get("/api/backups/local/ponder_chat-20261201-021500-manual.dump"), http.StatusNotFound)
}

// ---- releases ----

func TestListReleasesFeedsUpdateCache(t *testing.T) {
	hs := newHarness(t)
	hs.releases.list = &release.ReleaseList{
		CurrentVersion: "0.4.0",
		OpsReleases:    []release.ReleaseInfo{{Tag: "ops/v0.2.0", Version: "0.2.0", HasAsset: true}},
	}
	m := wantStatus(t, hs.get("/api/releases"), http.StatusOK)
	if m["currentVersion"] != "0.4.0" {
		t.Errorf("releases = %v", m)
	}
	if got := hs.updates.Get(); got.PonderOps != "ops/v0.2.0" || got.PonderChat != "" {
		t.Errorf("updates = %+v", got)
	}
}

func TestDeploy(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{"version":"v0.5.0","drainMode":"force","timeoutSeconds":30,"forceAfterTimeout":true}`), http.StatusAccepted)
	if m["deployRun"].(map[string]any)["id"] != "d1" {
		t.Errorf("deploy = %v", m)
	}
	want := release.DeployRequest{Version: "v0.5.0", DrainMode: "force", TimeoutSeconds: 30, ForceAfterTimeout: true}
	if hs.releases.deployReq != want || !strings.HasPrefix(hs.releases.actor, "token:") {
		t.Errorf("request = %+v actor %q", hs.releases.deployReq, hs.releases.actor)
	}

	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{}`), http.StatusBadRequest)
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{"version":"v1","drainMode":1}`), http.StatusBadRequest)
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `not json`), http.StatusBadRequest)
	hs.releases.err = fmt.Errorf("%w: drainMode must be safe or force", release.ErrInvalid)
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{"version":"v0.5.0","drainMode":"yolo"}`), http.StatusBadRequest)
	hs.releases.err = store.ErrDeployInProgress
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{"version":"v0.5.0"}`), http.StatusConflict)
	hs.releases.err = errors.New("readlink: permission denied")
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/deploy", `{"version":"v0.5.0"}`), http.StatusInternalServerError)
}

func TestRollback(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.do(http.MethodPost, "/api/releases/rollback", ""), http.StatusAccepted)
	if m["deployRun"].(map[string]any)["id"] != "d2" || hs.releases.rollback != "" || hs.releases.warnedFor != "0.3.0" ||
		!strings.Contains(m["migrationWarning"].(string), "code only") {
		t.Errorf("rollback = %v (warned for %q)", m, hs.releases.warnedFor)
	}
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/rollback", `{"releaseName":"20261201-101500-0.3.0"}`), http.StatusAccepted)
	if hs.releases.rollback != "20261201-101500-0.3.0" || hs.releases.warnedFor != "20261201-101500-0.3.0" {
		t.Errorf("named rollback = %q / %q", hs.releases.rollback, hs.releases.warnedFor)
	}
	hs.releases.err = fmt.Errorf("%w: no previous release", release.ErrInvalid)
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/rollback", ""), http.StatusBadRequest)
	hs.releases.err = store.ErrDeployInProgress
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/rollback", ""), http.StatusConflict)
}

func TestSelfUpdate(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.do(http.MethodPost, "/api/releases/self-update", `{"version":"ops/v0.2.0"}`), http.StatusAccepted)
	if m["deployRun"].(map[string]any)["target"] != "ponder-ops" || hs.releases.version != "ops/v0.2.0" {
		t.Errorf("self-update = %v", m)
	}
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/self-update", `{}`), http.StatusBadRequest)
	hs.releases.err = store.ErrDeployInProgress
	wantStatus(t, hs.do(http.MethodPost, "/api/releases/self-update", `{"version":"ops/v0.2.0"}`), http.StatusConflict)
}

func startDeploy(t *testing.T, st *store.Store, target string) store.DeployRun {
	t.Helper()
	run := store.DeployRun{Actor: "ops@acme", Target: target, ToVersion: "0.5.0", Steps: []store.DeployStep{{Name: "download", Status: store.StepPending}}}
	if err := st.TryStartDeployRun(context.Background(), &run); err != nil {
		t.Fatal(err)
	}
	return run
}

func TestListDeploys(t *testing.T) {
	hs := newHarness(t)
	m := wantStatus(t, hs.get("/api/deploys"), http.StatusOK)
	if len(m["deploys"].([]any)) != 0 {
		t.Errorf("empty = %v", m)
	}
	run := startDeploy(t, hs.st, store.TargetPonderChat)
	m = wantStatus(t, hs.get("/api/deploys?limit=10"), http.StatusOK)
	deploys := m["deploys"].([]any)
	if len(deploys) != 1 || deploys[0].(map[string]any)["id"] != run.ID {
		t.Errorf("deploys = %v", m)
	}
	wantStatus(t, hs.get("/api/deploys?limit=0"), http.StatusBadRequest)
}

// ---- SSE ----

type sseEvent struct {
	name string
	data string
}

// readEvents reads SSE frames ("event"/"data" or ": comment") until n
// events (comments included, as name ":") arrived or the stream ended.
func readEvents(t *testing.T, body io.Reader, n int) []sseEvent {
	t.Helper()
	sc := bufio.NewScanner(body)
	var out []sseEvent
	var cur sseEvent
	done := make(chan struct{})
	go func() {
		defer close(done)
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, ": "):
				out = append(out, sseEvent{name: ":", data: strings.TrimPrefix(line, ": ")})
			case strings.HasPrefix(line, "event: "):
				cur.name = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				cur.data = strings.TrimPrefix(line, "data: ")
			case line == "" && cur.name != "":
				out = append(out, cur)
				cur = sseEvent{}
			}
			if len(out) >= n {
				return
			}
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out after %d events: %+v", len(out), out)
	}
	return out
}

func sseGet(t *testing.T, srv *httptest.Server, path string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
	req.Header.Set("Authorization", "Bearer "+apiToken)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func checkSSEHeaders(t *testing.T, resp *http.Response) {
	t.Helper()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "text/event-stream" ||
		resp.Header.Get("Cache-Control") != "no-cache" || resp.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("SSE response = %d %v", resp.StatusCode, resp.Header)
	}
}

func runStatus(t *testing.T, e sseEvent) string {
	t.Helper()
	var run store.DeployRun
	if err := json.Unmarshal([]byte(e.data), &run); err != nil {
		t.Fatalf("event %+v: %v", e, err)
	}
	return run.Status
}

func TestDeployStreamFollowsARunningDeploy(t *testing.T) {
	hs := newHarness(t)
	run := startDeploy(t, hs.st, store.TargetPonderChat)
	updates := make(chan store.DeployRun, 4)
	hs.releases.subs[run.ID] = updates
	srv := httptest.NewServer(hs.h)
	defer srv.Close()

	resp := sseGet(t, srv, "/api/deploys/"+run.ID+"/stream")
	checkSSEHeaders(t, resp)

	step := run
	step.Steps = []store.DeployStep{{Name: "download", Status: store.StepRunning, Message: "12 MB"}}
	updates <- step
	final := step
	final.Status = store.StatusOK
	if err := hs.st.UpdateDeployRun(context.Background(), final); err != nil {
		t.Fatal(err)
	}
	updates <- final
	close(updates)

	events := readEvents(t, resp.Body, 4)
	names := []string{}
	for _, e := range events {
		names = append(names, e.name)
	}
	if strings.Join(names, ",") != "step,step,step,done" {
		t.Fatalf("events = %+v", events)
	}
	if runStatus(t, events[0]) != store.StatusRunning || !strings.Contains(events[1].data, "12 MB") ||
		runStatus(t, events[2]) != store.StatusOK || runStatus(t, events[3]) != store.StatusOK {
		t.Errorf("events = %+v", events)
	}
}

func TestDeployStreamReadsTheStoreWhenTheRunEnds(t *testing.T) {
	hs := newHarness(t)
	run := startDeploy(t, hs.st, store.TargetPonderChat)
	// Not running in this process (the fake's Subscribe returns a closed
	// channel): the final state comes from the store.
	srv := httptest.NewServer(hs.h)
	defer srv.Close()
	events := readEvents(t, sseGet(t, srv, "/api/deploys/"+run.ID+"/stream").Body, 2)
	if len(events) != 2 || events[0].name != "step" || events[1].name != "done" {
		t.Fatalf("events = %+v", events)
	}
}

func TestDeployStreamOfAFinishedDeploy(t *testing.T) {
	hs := newHarness(t)
	run := startDeploy(t, hs.st, store.TargetPonderOps)
	run.Status = store.StatusRolledBack
	if err := hs.st.UpdateDeployRun(context.Background(), run); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(hs.h)
	defer srv.Close()
	resp := sseGet(t, srv, "/api/deploys/"+run.ID+"/stream")
	checkSSEHeaders(t, resp)
	body, _ := io.ReadAll(resp.Body) // the server closes the stream
	events := readEvents(t, bytes.NewReader(body), 10)
	if len(events) != 2 || events[0].name != "step" || events[1].name != "done" || runStatus(t, events[1]) != store.StatusRolledBack {
		t.Fatalf("events = %+v", events)
	}
}

func TestDeployStreamUnknownID(t *testing.T) {
	hs := newHarness(t)
	if m := wantStatus(t, hs.get("/api/deploys/nope/stream"), http.StatusNotFound); m["error"] != "no such deploy" {
		t.Errorf("body = %v", m)
	}
}

func TestDeployStreamKeepAliveAndShutdown(t *testing.T) {
	hs := newHarness(t, func(d *Deps) { d.KeepAlive = 10 * time.Millisecond })
	run := startDeploy(t, hs.st, store.TargetPonderChat)
	hs.releases.subs[run.ID] = make(chan store.DeployRun)
	srv := httptest.NewServer(hs.h)
	defer srv.Close()
	resp := sseGet(t, srv, "/api/deploys/"+run.ID+"/stream")
	events := readEvents(t, resp.Body, 2)
	if events[0].name != "step" || events[1].name != ":" || events[1].data != "keepalive" {
		t.Fatalf("events = %+v", events)
	}
	hs.h.CloseStreams()
	done := make(chan struct{})
	go func() { _, _ = io.Copy(io.Discard, resp.Body); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("stream still open after CloseStreams")
	}
}

func TestLogStream(t *testing.T) {
	hs := newHarness(t, func(d *Deps) { d.KeepAlive = 20 * time.Millisecond })
	srv := httptest.NewServer(hs.h)
	defer srv.Close()

	resp := sseGet(t, srv, "/api/logs/stream?unit=caddy&lines=5000&priority=err")
	checkSSEHeaders(t, resp)
	if got := hs.logs.got(); got.Unit != "caddy" || got.Lines != maxLogLines || got.Priority != "err" || !got.Follow {
		t.Errorf("stream options = %+v", got)
	}
	ts := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	hs.logs.entries <- logs.LogEntry{Timestamp: ts, Unit: "caddy", Priority: 3, Message: "tls: handshake error", PID: 42}

	var logEvent, keepAlive *sseEvent
	for _, e := range readEvents(t, resp.Body, 3) {
		switch e.name {
		case "log":
			logEvent = &e
		case ":":
			keepAlive = &e
		}
		if logEvent != nil && keepAlive != nil {
			break
		}
	}
	if logEvent == nil || keepAlive == nil {
		t.Fatal("missing log event or keepalive")
	}
	var entry logs.LogEntry
	if err := json.Unmarshal([]byte(logEvent.data), &entry); err != nil || entry.Message != "tls: handshake error" || entry.PID != 42 || !entry.Timestamp.Equal(ts) {
		t.Errorf("log event = %+v (%v)", logEvent, err)
	}

	// Closing the connection stops journalctl.
	_ = resp.Body.Close()
	select {
	case <-hs.logs.stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("journalctl not stopped after the client left")
	}
}

func TestLogStreamDefaultsAndEnd(t *testing.T) {
	hs := newHarness(t)
	srv := httptest.NewServer(hs.h)
	defer srv.Close()
	resp := sseGet(t, srv, "/api/logs/stream")
	if got := hs.logs.got(); got.Unit != "ponder-chat" || got.Lines != logs.DefaultLines || got.Priority != "" {
		t.Errorf("defaults = %+v", got)
	}
	close(hs.logs.entries) // journalctl ended
	events := readEvents(t, resp.Body, 1)
	if events[0].name != "done" {
		t.Errorf("events = %+v", events)
	}
}

func TestLogStreamRejectsBadParams(t *testing.T) {
	hs := newHarness(t)
	for _, q := range []string{"unit=sshd", "unit=../etc", "priority=loud", "priority=9", "lines=-1", "lines=many"} {
		if m := wantStatus(t, hs.get("/api/logs/stream?"+q), http.StatusBadRequest); m["error"] == "" {
			t.Errorf("%s = %v", q, m)
		}
	}
}

// ---- console (SPA) ----

func TestSPAFallbackAndCaching(t *testing.T) {
	hs := newHarness(t)
	for _, path := range []string{"/", "/backups", "/releases/v1.2.0", "/index.html"} {
		rec := hs.get(path)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>console</title>") || rec.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s = %d %q %q", path, rec.Code, rec.Header().Get("Cache-Control"), rec.Body)
		}
	}
	for _, path := range []string{"/assets/_chunk-def.js", "/assets/app-123.css"} {
		rec := hs.get(path)
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != immutable {
			t.Errorf("%s = %d %q", path, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}
	if rec := hs.get("/favicon.svg"); rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("favicon = %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if rec := hs.get("/assets/missing.js"); rec.Code != http.StatusNotFound {
		t.Errorf("missing asset = %d", rec.Code)
	}
	if rec := hs.do(http.MethodPost, "/backups", ""); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST page = %d", rec.Code)
	}
	m := wantStatus(t, hs.get("/api/does-not-exist"), http.StatusNotFound)
	if m["error"] != "not found" {
		t.Errorf("api miss = %v", m)
	}
}

func TestSPAServesPrecompressedAssets(t *testing.T) {
	hs := newHarness(t)
	rec := hs.get("/assets/index-abc.js", "Accept-Encoding", "br, gzip;q=0.8")
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" ||
		rec.Header().Get("Vary") != "Accept-Encoding" || rec.Header().Get("Cache-Control") != immutable ||
		!strings.HasPrefix(rec.Header().Get("Content-Type"), "text/javascript") {
		t.Fatalf("gzip asset = %d %v", rec.Code, rec.Header())
	}
	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatal(err)
	}
	if plain, _ := io.ReadAll(zr); string(plain) != "console.log(1)" {
		t.Errorf("decompressed = %q", plain)
	}

	for _, enc := range []string{"", "br", "gzip;q=0"} {
		rec := hs.get("/assets/index-abc.js", "Accept-Encoding", enc)
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" || rec.Body.String() != "console.log(1)" ||
			rec.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("Accept-Encoding %q = %d %v %q", enc, rec.Code, rec.Header(), rec.Body)
		}
	}
}

func TestAcceptsGzip(t *testing.T) {
	for header, want := range map[string]bool{
		"gzip": true, "deflate, gzip": true, "GZIP;q=0.5": true, "*": true,
		"": false, "br": false, "gzip;q=0": false, "gzip; q=0.000": false,
	} {
		if got := acceptsGzip(header); got != want {
			t.Errorf("acceptsGzip(%q) = %v", header, got)
		}
	}
}

func TestDevWebDirectory(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeDump(t, dir, "index.html", "<title>from disk</title>")
	hs := newHarness(t, func(d *Deps) { d.WebFS, d.DevWeb = nil, dir })
	if rec := hs.get("/releases"); !strings.Contains(rec.Body.String(), "from disk") {
		t.Errorf("dev dir = %d %q", rec.Code, rec.Body)
	}
}

func TestDevWebProxy(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "vite %s", r.URL.Path)
	}))
	defer vite.Close()
	hs := newHarness(t, func(d *Deps) { d.WebFS, d.DevWeb = nil, vite.URL })
	if rec := hs.get("/src/main.tsx"); rec.Body.String() != "vite /src/main.tsx" {
		t.Errorf("proxy = %d %q", rec.Code, rec.Body)
	}
	// /api stays with Go.
	wantStatus(t, hs.get("/api/me"), http.StatusOK)
}

func TestDevWebMustBeAURLOrDirectory(t *testing.T) {
	for _, dev := range []string{"not a url", filepath.Join(t.TempDir(), "missing"), "http://"} {
		d := newHarness(t).h.d
		d.DevWeb, d.WebFS = dev, nil
		if _, err := NewHandler(d); err == nil {
			t.Errorf("--dev-web %q accepted", dev)
		}
	}
	d := newHarness(t).h.d
	d.WebFS = nil
	if _, err := NewHandler(d); err == nil {
		t.Error("no WebFS and no DevWeb accepted")
	}
}

// ---- update checker ----

func TestUpdateCheckerNeverBlocks(t *testing.T) {
	release1 := make(chan struct{})
	calls := 0
	var mu sync.Mutex
	c := NewUpdateChecker(func(ctx context.Context) (*release.ReleaseList, error) {
		mu.Lock()
		calls++
		mu.Unlock()
		<-release1
		return &release.ReleaseList{
			CurrentVersion: "0.4.0",
			PonderReleases: []release.ReleaseInfo{
				{Tag: "v0.6.0-rc.1", Version: "0.6.0-rc.1", HasAsset: true, Prerelease: true},
				{Tag: "v0.5.1", Version: "0.5.1", HasAsset: false},
				{Tag: "v0.5.0", Version: "0.5.0", HasAsset: true},
				{Tag: "v0.3.0", Version: "0.3.0", HasAsset: true},
			},
			OpsReleases: []release.ReleaseInfo{{Tag: "ops/v0.1.0", Version: "0.1.0", HasAsset: true}},
		}, nil
	}, "ops/v0.1.0")
	start := time.Now()
	for i := 0; i < 3; i++ {
		if got := c.Get(); got != (sysinfo.UpdateInfo{}) {
			t.Fatalf("Get = %+v", got)
		}
	}
	if time.Since(start) > time.Second {
		t.Fatal("Get blocked on GitHub")
	}
	close(release1)
	c.Wait()
	if got := c.Get(); got.PonderChat != "v0.5.0" || got.PonderOps != "" {
		t.Errorf("Get = %+v", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Errorf("GitHub asked %d times", calls)
	}
}

func TestUpdateCheckerKeepsAnswerWhenGitHubFails(t *testing.T) {
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	fail := false
	c := NewUpdateChecker(func(context.Context) (*release.ReleaseList, error) {
		if fail {
			return nil, errors.New("github down")
		}
		return &release.ReleaseList{OpsReleases: []release.ReleaseInfo{{Tag: "ops/v0.2.0", Version: "0.2.0", HasAsset: true}}}, nil
	}, "0.1.0")
	c.Now = func() time.Time { return now }
	c.Refresh(context.Background())
	if c.Get().PonderOps != "ops/v0.2.0" {
		t.Fatalf("Get = %+v", c.Get())
	}
	fail = true
	now = now.Add(time.Hour)
	c.Refresh(context.Background())
	c.Observe(&release.ReleaseList{GitHubError: "rate limited"})
	if got := c.Get(); got.PonderOps != "ops/v0.2.0" {
		t.Errorf("after failures Get = %+v", got)
	}
	c.Wait()
}

func TestNewestAfterSkipsUnknownCurrent(t *testing.T) {
	rels := []release.ReleaseInfo{{Tag: "ops/v0.2.0", Version: "0.2.0", HasAsset: true}}
	for _, current := range []string{"dev", "", "unknown"} {
		if got := newestAfter(rels, current); got != "" {
			t.Errorf("newestAfter(%q) = %q", current, got)
		}
	}
	if got := newestAfter(rels, "ops/v0.2.0-rc.1"); got != "ops/v0.2.0" {
		t.Errorf("rc -> final = %q", got)
	}
}

func TestStreamsOutliveTheServerWriteTimeout(t *testing.T) {
	hs := newHarness(t)
	srv := httptest.NewUnstartedServer(hs.h)
	srv.Config.WriteTimeout = 50 * time.Millisecond
	srv.Start()
	defer srv.Close()
	defer hs.h.CloseStreams() // before Close, which waits for open streams

	resp := sseGet(t, srv, "/api/logs/stream")
	time.Sleep(200 * time.Millisecond) // well past WriteTimeout
	select {
	case hs.logs.entries <- logs.LogEntry{Unit: "ponder-chat", Message: "still here"}:
	case <-hs.logs.stopped:
		t.Fatal("the stream ended at the server's WriteTimeout")
	case <-time.After(5 * time.Second):
		t.Fatal("the stream stopped reading")
	}
	events := readEvents(t, resp.Body, 1)
	if events[0].name != "log" || !strings.Contains(events[0].data, "still here") {
		t.Fatalf("events = %+v", events)
	}
}
