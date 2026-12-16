package release

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

const (
	testRepo   = "bwhtech/ponder_chat"
	testABI    = "137"
	prevName   = "20260101-000000-0.3.0"
	newVersion = "0.4.0"
)

// --- tarballs ---------------------------------------------------------------

type tarEntry struct {
	name  string
	body  string
	mode  int64
	link  string
	typ   byte
	mtime time.Time
}

func makeTarGz(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		typ := e.typ
		if typ == 0 {
			typ = tar.TypeReg
		}
		mode := e.mode
		if mode == 0 {
			mode = 0o644
			if typ == tar.TypeDir {
				mode = 0o755
			}
		}
		mtime := e.mtime
		if mtime.IsZero() {
			mtime = time.Now().Add(-time.Hour)
		}
		hdr := &tar.Header{Name: e.name, Mode: mode, Typeflag: typ, Linkname: e.link, ModTime: mtime}
		if typ == tar.TypeReg {
			hdr.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if typ == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

var sandboxFiles = map[string]string{
	"package-lock.json": `{"lockfileVersion":3}`,
	"packages.ts":       `export const packages = ["numpy"];`,
	"setup.sh":          "#!/bin/sh\necho setup\n",
}

func testPyodideHash(files map[string]string) string {
	h := sha256.New()
	for _, name := range pyodideFiles {
		h.Write([]byte(files[name]))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

type tarballOpts struct {
	version    string
	abi        string
	arch       string
	sandbox    map[string]string
	noManifest bool
}

// ponderTarball is a small Ponder Chat release in the layout
// scripts/package-release.ts makes.
func ponderTarball(t *testing.T, o tarballOpts) []byte {
	t.Helper()
	if o.version == "" {
		o.version = newVersion
	}
	if o.abi == "" {
		o.abi = testABI
	}
	if o.arch == "" {
		o.arch = "x64"
	}
	if o.sandbox == nil {
		o.sandbox = sandboxFiles
	}
	manifest, _ := json.Marshal(Manifest{
		Version: o.version, Commit: "abc123", BuiltAt: "2026-12-01T00:00:00Z", NodeABI: o.abi,
		NodeVersion: "v24.11.0", Arch: o.arch, Platform: "linux", PyodideHash: testPyodideHash(o.sandbox),
	})
	entries := []tarEntry{
		{name: ".output/server/index.mjs", body: "export {}"},
		{name: "dist/index.html", body: "<html>" + o.version},
		{name: "dist/assets/app-new.js", body: "new app"},
		{name: "dist/assets/shared.js", body: "shared from " + o.version},
		{name: "node_modules/pkg/cli.js", body: "#!/usr/bin/env node", mode: 0o755},
		{name: "node_modules/.bin/bootstrap", typ: tar.TypeSymlink, link: "../pkg/cli.js"},
	}
	for _, name := range pyodideFiles {
		entries = append(entries, tarEntry{name: "sandbox/pyodide/" + name, body: o.sandbox[name]})
	}
	if !o.noManifest {
		entries = append(entries, tarEntry{name: ManifestFile, body: string(manifest)})
	}
	return makeTarGz(t, entries)
}

func checksums(files map[string][]byte) []byte {
	var b strings.Builder
	for name, data := range files {
		sum := sha256.Sum256(data)
		fmt.Fprintf(&b, "%s  %s\n", hex.EncodeToString(sum[:]), name)
	}
	return []byte(b.String())
}

// --- fake GitHub ------------------------------------------------------------

type fakeGitHub struct {
	t            *testing.T
	srv          *httptest.Server
	mu           sync.Mutex
	releases     []GitHubRelease
	assets       map[int][]byte
	assetNames   map[int]string
	downloads    map[string]int
	nextID       int
	status       int  // non-zero: every request answers this
	rateLimitAPI bool // true: REST /repos/.../releases answers 403 rate-limited while /downloads/ still serves assets
	auth         []string
}

func newFakeGitHub(t *testing.T) *fakeGitHub {
	f := &fakeGitHub{t: t, assets: map[int][]byte{}, assetNames: map[int]string{}, downloads: map[string]int{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeGitHub) downloadCount(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.downloads[name]
}

func (f *fakeGitHub) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	if f.status != 0 {
		http.Error(w, `{"message":"Bad credentials"}`, f.status)
		return
	}
	switch {
	case r.URL.Path == "/repos/"+testRepo+"/releases":
		if f.rateLimitAPI {
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.Header().Set("X-RateLimit-Reset", strconv.FormatInt(time.Now().Add(30*time.Minute).Unix(), 10))
			http.Error(w, `{"message":"API rate limit exceeded"}`, http.StatusForbidden)
			return
		}
		if r.URL.Query().Get("page") != "1" {
			_, _ = w.Write([]byte("[]"))
			return
		}
		_ = json.NewEncoder(w).Encode(f.releases)
	case strings.HasPrefix(r.URL.Path, "/assets/"):
		id, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/assets/"))
		data, ok := f.assets[id]
		if !ok || r.Header.Get("Accept") != "application/octet-stream" {
			http.NotFound(w, r)
			return
		}
		f.downloads[f.assetNames[id]]++
		_, _ = w.Write(data)
	case strings.HasPrefix(r.URL.Path, "/downloads/"):
		id, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/downloads/"))
		data, ok := f.assets[id]
		if !ok {
			http.NotFound(w, r)
			return
		}
		f.downloads[f.assetNames[id]]++
		_, _ = w.Write(data)
	default:
		http.NotFound(w, r)
	}
}

// addRelease publishes tag with files as assets; with sums, checksums.txt
// is added from the files' real sha256 unless files already holds one.
func (f *fakeGitHub) addRelease(tag string, files map[string][]byte, sums bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if sums {
		if _, ok := files[ChecksumsAsset]; !ok {
			files[ChecksumsAsset] = checksums(files)
		}
	}
	rel := GitHubRelease{
		TagName: tag, Name: tag, Body: "Notes for " + tag,
		PublishedAt: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		HTMLURL:     "https://github.com/" + testRepo + "/releases/tag/" + tag,
	}
	for name, data := range files {
		f.nextID++
		f.assets[f.nextID] = data
		f.assetNames[f.nextID] = name
		rel.Assets = append(rel.Assets, GitHubAsset{
			Name:        name,
			Size:        int64(len(data)),
			APIURL:      fmt.Sprintf("%s/assets/%d", f.srv.URL, f.nextID),
			DownloadURL: fmt.Sprintf("%s/downloads/%d", f.srv.URL, f.nextID),
		})
	}
	f.releases = append([]GitHubRelease{rel}, f.releases...)
}

func (f *fakeGitHub) client() *HTTPGitHub {
	c := NewGitHubClient(testRepo, "secret-token")
	c.BaseURL = f.srv.URL
	return c
}

// --- fake Ponder Chat -------------------------------------------------------

type fakePonder struct {
	mu         sync.Mutex
	drainCalls []bool
	draining   bool
	active     []int // popped per Status call; the last value stays. -1: the count is unknown (activeRuns null, dbOk false)
	down       bool
	// healthy decides dbOk/webBuildPresent/workerLockHeld; nil means true.
	healthy func() bool
}

func (p *fakePonder) Status(context.Context) (PonderStatus, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.down {
		return PonderStatus{}, errors.New("connection refused")
	}
	active := 0
	if len(p.active) > 0 {
		active = p.active[0]
		if len(p.active) > 1 {
			p.active = p.active[1:]
		}
	}
	ok := p.healthy == nil || p.healthy()
	status := PonderStatus{
		ActiveRuns: &active, Draining: p.draining, Version: "fake",
		DBOk: ok, WebBuildPresent: ok, WorkerLockHeld: ok,
	}
	if active < 0 {
		status.ActiveRuns, status.DBOk = nil, false
	}
	return status, nil
}

func (p *fakePonder) SetDrain(_ context.Context, draining bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.down {
		return errors.New("connection refused")
	}
	p.drainCalls = append(p.drainCalls, draining)
	p.draining = draining
	return nil
}

func (p *fakePonder) drains() []bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]bool(nil), p.drainCalls...)
}

// --- fake system ------------------------------------------------------------

type fakeSystem struct {
	mu       sync.Mutex
	restarts int
	configs  []string
	// calls is every RestartApp ("restart") and ApplyConfig ("config <name>"), in order.
	calls     []string
	bootstrap []string
	pyodide   []string
	abi       string
	free      uint64
	exits     int
	applyErr  error
}

func (s *fakeSystem) RestartApp(context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.restarts++
	s.calls = append(s.calls, "restart")
	return nil
}

func (s *fakeSystem) ApplyConfig(_ context.Context, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.configs = append(s.configs, name)
	s.calls = append(s.calls, "config "+name)
	return s.applyErr
}

func (s *fakeSystem) RunBootstrap(_ context.Context, dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.bootstrap = append(s.bootstrap, dir)
	return nil
}

func (s *fakeSystem) RunPyodideSetup(_ context.Context, dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pyodide = append(s.pyodide, dir)
	sandbox := filepath.Join(dir, "sandbox", "pyodide")
	for _, sub := range []string{"node_modules", "vendor"} {
		if err := os.MkdirAll(filepath.Join(sandbox, sub), 0o755); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(sandbox, "vendor", "built-fresh"), []byte("fresh"), 0o644)
}

func (s *fakeSystem) NodeABI(context.Context) (string, error) { return s.abi, nil }

func (s *fakeSystem) FreeDiskBytes(string) (uint64, error) { return s.free, nil }

func (s *fakeSystem) SelfExit() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.exits++
}

func (s *fakeSystem) snapshot() fakeSystem {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fakeSystem{
		restarts: s.restarts, configs: append([]string(nil), s.configs...), calls: append([]string(nil), s.calls...),
		bootstrap: append([]string(nil), s.bootstrap...), pyodide: append([]string(nil), s.pyodide...),
		exits: s.exits,
	}
}

// --- environment ------------------------------------------------------------

type testEnv struct {
	t      *testing.T
	root   string
	store  *store.Store
	gh     *fakeGitHub
	ponder *fakePonder
	sys    *fakeSystem
	mgr    *Manager
	opts   Options
	// backupGate, when set, blocks the pre-update backup until closed.
	backupGate chan struct{}
	backups    []string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := t.TempDir()
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	e := &testEnv{
		t:      t,
		root:   root,
		store:  st,
		gh:     newFakeGitHub(t),
		ponder: &fakePonder{},
		sys:    &fakeSystem{abi: testABI, free: 10 << 30},
	}
	e.opts = Options{
		RootDir:       root,
		Store:         st,
		GitHub:        e.gh.client(),
		Ponder:        e.ponder,
		System:        e.sys,
		PreBackup:     e.preBackup,
		HostOS:        "linux",
		HostArch:      "amd64",
		PollInterval:  5 * time.Millisecond,
		HealthTimeout: 200 * time.Millisecond,
		SelfExitDelay: 10 * time.Millisecond,
		OpsVersion:    "0.1.0",
	}
	return e
}

func (e *testEnv) manager() *Manager {
	e.t.Helper()
	if e.mgr == nil {
		m, err := New(e.opts)
		if err != nil {
			e.t.Fatal(err)
		}
		e.mgr = m
	}
	return e.mgr
}

func (e *testEnv) preBackup(ctx context.Context, trigger, version string) (*store.BackupRun, error) {
	if e.backupGate != nil {
		<-e.backupGate
	}
	run := &store.BackupRun{
		Trigger: trigger, Status: store.StatusOK, ReleaseVersion: version,
		LocalPath: "/var/backups/ponder-chat/pre-update-" + version + ".dump",
	}
	if err := e.store.CreateBackupRun(ctx, run); err != nil {
		return nil, err
	}
	e.backups = append(e.backups, run.ID)
	return run, nil
}

func (e *testEnv) releasesDir() string { return filepath.Join(e.root, "releases") }

func (e *testEnv) write(rel, body string, mtime time.Time) {
	e.t.Helper()
	p := filepath.Join(e.root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		e.t.Fatal(err)
	}
	if !mtime.IsZero() {
		if err := os.Chtimes(p, mtime, mtime); err != nil {
			e.t.Fatal(err)
		}
	}
}

func (e *testEnv) read(rel string) string {
	e.t.Helper()
	data, err := os.ReadFile(filepath.Join(e.root, rel))
	if err != nil {
		e.t.Fatal(err)
	}
	return string(data)
}

// installPrevious installs the live release 0.3.0: a reusable Python
// sandbox (when hash is "", the current sandbox's hash) and dist/assets of
// different ages.
func (e *testEnv) installPrevious(hash string) {
	e.t.Helper()
	if hash == "" {
		hash = testPyodideHash(sandboxFiles)
	}
	base := "releases/" + prevName + "/"
	manifest, _ := json.Marshal(Manifest{Version: "0.3.0", NodeABI: testABI, Arch: "x64", Platform: "linux"})
	e.write(base+ManifestFile, string(manifest), time.Time{})
	for name, body := range sandboxFiles {
		e.write(base+"sandbox/pyodide/"+name, body, time.Time{})
	}
	e.write(base+"sandbox/pyodide/.hash", hash+"\n", time.Time{})
	e.write(base+"sandbox/pyodide/node_modules/pyodide/index.js", "pyodide", time.Time{})
	e.write(base+"sandbox/pyodide/vendor/pyodide.wasm", "wasm", time.Time{})
	if err := os.Symlink("pyodide/index.js", filepath.Join(e.root, base+"sandbox/pyodide/node_modules/link.js")); err != nil {
		e.t.Fatal(err)
	}
	now := time.Now()
	e.write(base+"dist/assets/old-recent.js", "recent", now.Add(-48*time.Hour))
	e.write(base+"dist/assets/old-stale.js", "stale", now.Add(-20*24*time.Hour))
	e.write(base+"dist/assets/shared.js", "shared from 0.3.0", now.Add(-time.Hour))
	if err := os.Symlink(filepath.Join(e.releasesDir(), prevName), filepath.Join(e.root, "current")); err != nil {
		e.t.Fatal(err)
	}
}

// publish adds the v<version> release with a tarball and checksums.txt.
func (e *testEnv) publish(version string, tarball []byte) {
	e.gh.addRelease("v"+version, map[string][]byte{PonderAssetName(version): tarball}, true)
}

func (e *testEnv) currentTarget() string {
	e.t.Helper()
	target, err := os.Readlink(filepath.Join(e.root, "current"))
	if err != nil {
		e.t.Fatal(err)
	}
	return filepath.Base(target)
}

// deploy starts a deploy, waits for it and returns the stored run.
func (e *testEnv) deploy(req DeployRequest) store.DeployRun {
	e.t.Helper()
	m := e.manager()
	run, err := m.StartDeploy(context.Background(), "ops@example.com", req)
	if err != nil {
		e.t.Fatalf("StartDeploy: %v", err)
	}
	m.Wait()
	final, err := e.store.GetDeployRun(context.Background(), run.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	return final
}

func stepByName(t *testing.T, run store.DeployRun, name string) store.DeployStep {
	t.Helper()
	for _, s := range run.Steps {
		if s.Name == name {
			return s
		}
	}
	t.Fatalf("no step %q in %+v", name, run.Steps)
	return store.DeployStep{}
}

func newReleaseDirs(t *testing.T, releasesDir string) []string {
	t.Helper()
	names, err := releaseDirNames(releasesDir)
	if err != nil {
		t.Fatal(err)
	}
	return names
}
