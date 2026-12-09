package sysinfo

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo/sysinfotest"
)

const meminfo = `MemTotal:        8000000 kB
MemFree:          500000 kB
MemAvailable:    2000000 kB
Buffers:          100000 kB
`

func TestParseMeminfo(t *testing.T) {
	m, err := ParseMeminfo(strings.NewReader(meminfo))
	if err != nil {
		t.Fatal(err)
	}
	if m.TotalBytes != 8000000*1024 || m.AvailableBytes != 2000000*1024 {
		t.Fatalf("got %+v", m)
	}
	if got := m.AvailablePercent(); got != 25 {
		t.Errorf("AvailablePercent = %d, want 25", got)
	}
	if got := m.UsedPercent(); got != 75 {
		t.Errorf("UsedPercent = %v, want 75", got)
	}
}

func TestParseMeminfoTruncatesLikeAwk(t *testing.T) {
	m, err := ParseMeminfo(strings.NewReader("MemTotal: 1000 kB\nMemAvailable: 99 kB\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got := m.AvailablePercent(); got != 9 {
		t.Errorf("AvailablePercent = %d, want 9 (int(9.9))", got)
	}
}

func TestParseMeminfoErrors(t *testing.T) {
	for name, input := range map[string]string{
		"missing available": "MemTotal: 1000 kB\n",
		"bad number":        "MemTotal: x kB\nMemAvailable: 1 kB\n",
		"bad unit":          "MemTotal: 1 MB\nMemAvailable: 1 kB\n",
		"empty":             "",
	} {
		if _, err := ParseMeminfo(strings.NewReader(input)); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestParseLoadavgAndUptime(t *testing.T) {
	load, err := ParseLoadavg("0.42 0.30 0.25 1/234 5678\n")
	if err != nil || load != 0.42 {
		t.Errorf("ParseLoadavg = %v, %v", load, err)
	}
	up, err := ParseUptime("12345.67 54321.00\n")
	if err != nil || up != 12345.67 {
		t.Errorf("ParseUptime = %v, %v", up, err)
	}
	if _, err := ParseLoadavg(""); err == nil {
		t.Error("ParseLoadavg(\"\") no error")
	}
	if _, err := ParseUptime("abc"); err == nil {
		t.Error("ParseUptime(abc) no error")
	}
}

func TestDiskUsagePercentMatchesDF(t *testing.T) {
	// 100 blocks, 20 free of which 5 reserved for root: df says 80/(80+15) = 84.2% -> 85%.
	d := DiskUsage{TotalBytes: 100, FreeBytes: 15, UsedBytes: 80}
	if got := d.DFPercent(); got != 85 {
		t.Errorf("DFPercent = %d, want 85", got)
	}
	if got := (DiskUsage{}).UsedPercent(); got != 0 {
		t.Errorf("empty UsedPercent = %v", got)
	}
}

func TestRealStatFS(t *testing.T) {
	d, err := (&Collector{DiskPath: t.TempDir()}).Disk()
	if err != nil {
		t.Fatal(err)
	}
	if d.TotalBytes == 0 || d.UsedPercent() < 0 || d.UsedPercent() > 100 {
		t.Errorf("implausible disk usage %+v", d)
	}
}

func fakeProc(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{
		"meminfo": meminfo,
		"loadavg": "1.50 1.00 0.50 2/300 999\n",
		"uptime":  "3600.50 7000.00\n",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestHostStats(t *testing.T) {
	c := &Collector{
		ProcRoot: fakeProc(t),
		StatFS: func(path string) (DiskUsage, error) {
			if path != "/" {
				t.Errorf("statfs path = %q", path)
			}
			return DiskUsage{TotalBytes: 1000, FreeBytes: 600, UsedBytes: 400}, nil
		},
	}
	h, err := c.HostStats(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := HostStats{
		DiskUsedPercent: 40, DiskFreeBytes: 600, DiskTotalBytes: 1000,
		MemUsedPercent: 75, MemAvailableBytes: 2000000 * 1024, MemTotalBytes: 8000000 * 1024,
		LoadAvg1: 1.5, UptimeSeconds: 3600.5,
	}
	if h != want {
		t.Errorf("HostStats = %+v\nwant %+v", h, want)
	}
}

func TestHostStatsKeepsWhatItCouldRead(t *testing.T) {
	c := &Collector{
		ProcRoot: t.TempDir(), // nothing there
		StatFS:   func(string) (DiskUsage, error) { return DiskUsage{TotalBytes: 10, FreeBytes: 5, UsedBytes: 5}, nil },
	}
	h, err := c.HostStats(context.Background())
	if err == nil {
		t.Fatal("no error for missing /proc files")
	}
	if h.DiskTotalBytes != 10 {
		t.Errorf("disk not kept: %+v", h)
	}
}

func testConfig(t *testing.T, url string) *config.Config {
	t.Helper()
	cfg := config.DefaultConfig()
	cfg.Instance = config.InstanceConfig{ID: "acme", Domain: "chat.acme.org", OpsDomain: "ops.acme.org"}
	cfg.Ponder.InternalURL = url
	secretFile := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secretFile, []byte("s3cret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg.Ponder.InternalSecretFile = secretFile
	return &cfg
}

func statusServer(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/_internal/status" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer s3cret" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"Unauthorized"}`))
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

const statusJSON = `{"activeRuns":2,"draining":false,"version":"v0.4.0","uptimeSeconds":120.5,"dbOk":true,"workerLockHeld":true,"pythonReady":false,"webBuildPresent":true,"s3Enabled":true}`

func TestFetchPonderStatus(t *testing.T) {
	srv := statusServer(t, 200, statusJSON)
	c := &Collector{Config: testConfig(t, srv.URL+"/")}
	got, err := c.FetchPonderStatus(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.ActiveRuns == nil || *got.ActiveRuns != 2 {
		t.Fatalf("activeRuns = %v, want 2", got.ActiveRuns)
	}
	got.ActiveRuns = nil
	want := PonderStatus{
		Reachable: true, Version: "v0.4.0", UptimeSeconds: 120.5,
		DBOk: true, WorkerLockHeld: true, WebBuildPresent: true, S3Enabled: true,
	}
	if got != want {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
	if !got.Healthy() || len(got.Problems()) != 0 {
		t.Errorf("Healthy = %v, Problems = %v", got.Healthy(), got.Problems())
	}
}

// Ponder Chat answers activeRuns null when its database does not answer:
// the overview must show an unknown count, not 0.
func TestFetchPonderStatusKeepsAnUnknownRunCount(t *testing.T) {
	srv := statusServer(t, 200, `{"activeRuns":null,"dbOk":false,"version":"v0.4.0"}`)
	got, err := (&Collector{Config: testConfig(t, srv.URL)}).FetchPonderStatus(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.ActiveRuns != nil {
		t.Errorf("activeRuns = %d, want nil", *got.ActiveRuns)
	}
	out, _ := json.Marshal(got)
	if !strings.Contains(string(out), `"activeRuns":null`) {
		t.Errorf("JSON %s does not keep activeRuns null", out)
	}
}

func TestFetchPonderStatusErrors(t *testing.T) {
	t.Run("wrong secret", func(t *testing.T) {
		srv := statusServer(t, 200, statusJSON)
		cfg := testConfig(t, srv.URL)
		cfg.Ponder.InternalSecret = "nope"
		got, err := (&Collector{Config: cfg}).FetchPonderStatus(context.Background())
		if err == nil || got.Reachable || !strings.Contains(got.Error, "401") {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("server down", func(t *testing.T) {
		srv := statusServer(t, 200, statusJSON)
		srv.Close()
		got, err := (&Collector{Config: testConfig(t, srv.URL)}).FetchPonderStatus(context.Background())
		if err == nil || got.Reachable || got.Problems()[0] != "it does not answer /_internal/status" {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("no secret", func(t *testing.T) {
		cfg := testConfig(t, "http://127.0.0.1:1")
		cfg.Ponder.InternalSecretFile = filepath.Join(t.TempDir(), "missing")
		if _, err := (&Collector{Config: cfg}).FetchPonderStatus(context.Background()); err == nil {
			t.Error("no error without a secret")
		}
	})
	t.Run("bad json", func(t *testing.T) {
		srv := statusServer(t, 200, "<html>")
		if _, err := (&Collector{Config: testConfig(t, srv.URL)}).FetchPonderStatus(context.Background()); err == nil {
			t.Error("no error for bad JSON")
		}
	})
}

func TestPonderStatusProblems(t *testing.T) {
	p := PonderStatus{Reachable: true, DBOk: false, WebBuildPresent: false, WorkerLockHeld: false}
	if p.Healthy() {
		t.Error("Healthy with everything down")
	}
	if got := strings.Join(p.Problems(), "; "); got != "the database does not answer; the web build is missing; it does not hold the workflow worker lock" {
		t.Errorf("Problems = %q", got)
	}
}

func TestServiceStates(t *testing.T) {
	var calls []string
	c := &Collector{Run: func(_ context.Context, name string, args ...string) ([]byte, error) {
		calls = append(calls, name+" "+strings.Join(args, " "))
		switch args[1] {
		case "ponder-chat":
			return []byte("active\n"), nil
		case "postgresql":
			return []byte("failed\n"), errors.New("exit status 3")
		case "caddy":
			return []byte("inactive\n"), errors.New("exit status 3")
		default:
			return nil, errors.New("exec: not found")
		}
	}}
	got := c.ServiceStates(context.Background())
	want := []ServiceState{
		{Name: "ponder-chat", State: "active", Active: true},
		{Name: "postgresql", State: "failed"},
		{Name: "caddy", State: "inactive"},
		{Name: "jaeger", State: "unknown"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
	if calls[0] != "systemctl is-active ponder-chat" {
		t.Errorf("command = %q", calls[0])
	}
}

func TestDBStats(t *testing.T) {
	db := (&sysinfotest.FakeDB{}).On("pg_database_size", int64(123456), int64(3), int64(10), int64(200), int64(4), "16.4")
	got := (&Collector{DB: db}).DBStats(context.Background())
	want := DBStats{OK: true, SizeBytes: 123456, ActiveRuns: 3, Users: 10, Threads: 200, Workspaces: 4, PGVersion: "16.4"}
	if got != want {
		t.Errorf("got %+v", got)
	}
	q := db.Queries[0]
	for _, part := range []string{"current_database()", "thread_runs where finished_at is null", "from users", "from threads", "from workspaces"} {
		if !strings.Contains(q, part) {
			t.Errorf("query lacks %q", part)
		}
	}
}

func TestDBStatsGraceful(t *testing.T) {
	if got := (&Collector{}).DBStats(context.Background()); got.OK || got.Error == "" {
		t.Errorf("no DB: %+v", got)
	}
	db := &sysinfotest.FakeDB{Err: errors.New("connection refused")}
	if got := (&Collector{DB: db}).DBStats(context.Background()); got.OK || got.Error != "connection refused" {
		t.Errorf("down DB: %+v", got)
	}
}

func TestOpenDBIsLazyAndReadOnly(t *testing.T) {
	pool, err := OpenDB(context.Background(), "postgres://ponder_backup:pw@127.0.0.1:1/ponder_chat?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	params := pool.Config().ConnConfig.RuntimeParams
	if params["default_transaction_read_only"] != "on" || params["timezone"] != "UTC" {
		t.Errorf("runtime params = %v", params)
	}
	if _, err := OpenDB(context.Background(), "::not a dsn"); err == nil {
		t.Error("no error for a bad DSN")
	}
}

type fakeStore struct {
	backup  *store.BackupRun
	restore *store.RestoreTest
	checks  []store.SentinelCheck
	err     error
}

func (f fakeStore) LatestSuccessfulBackupRun(context.Context) (store.BackupRun, error) {
	if f.err != nil {
		return store.BackupRun{}, f.err
	}
	if f.backup == nil {
		return store.BackupRun{}, store.ErrNotFound
	}
	return *f.backup, nil
}

func (f fakeStore) LatestSuccessfulRestoreTest(context.Context) (store.RestoreTest, error) {
	if f.restore == nil {
		return store.RestoreTest{}, store.ErrNotFound
	}
	return *f.restore, nil
}

func (f fakeStore) ListSentinelChecks(context.Context) ([]store.SentinelCheck, error) {
	return f.checks, nil
}

func TestOverviewJSONShape(t *testing.T) {
	srv := statusServer(t, 200, statusJSON)
	c := &Collector{
		Config:   testConfig(t, srv.URL),
		ProcRoot: fakeProc(t),
		StatFS:   func(string) (DiskUsage, error) { return DiskUsage{TotalBytes: 100, FreeBytes: 50, UsedBytes: 50}, nil },
		Run: func(context.Context, string, ...string) ([]byte, error) {
			return []byte("active\n"), nil
		},
		DB: (&sysinfotest.FakeDB{}).On("pg_database_size", int64(1), int64(2), int64(3), int64(4), int64(5), "16"),
	}
	now := time.Date(2026, 12, 7, 2, 15, 0, 0, time.UTC)
	st := fakeStore{
		backup: &store.BackupRun{ID: "b1", StartedAt: now, Status: "ok", S3Keys: []string{"k"}, Tiers: []string{"daily"}},
		checks: []store.SentinelCheck{{CheckKey: "disk", Status: "ok", CheckedAt: now}},
	}
	snap, err := c.Overview(context.Background(), st, "ops/v0.1.0", UpdateInfo{PonderChat: "v0.5.0"})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"instance", "versions", "services", "host", "database", "ponder", "latestBackup", "latestRestoreTest", "checks"} {
		if _, ok := doc[key]; !ok {
			t.Errorf("overview lacks %q: %s", key, raw)
		}
	}
	if doc["latestRestoreTest"] != nil {
		t.Errorf("latestRestoreTest = %v, want null", doc["latestRestoreTest"])
	}
	// The console (ops/web/src/lib/api.ts, Overview) reads instance as an object, not a string.
	if instance, ok := doc["instance"].(map[string]any); !ok || instance["id"] != "acme" || instance["domain"] != "chat.acme.org" || instance["opsDomain"] != "ops.acme.org" {
		t.Errorf("instance = %#v, want {id, domain, opsDomain}", doc["instance"])
	}
	if ponder := doc["ponder"].(map[string]any); ponder["activeRuns"] != float64(2) {
		t.Errorf("ponder.activeRuns = %v", ponder["activeRuns"])
	}
	versions := doc["versions"].(map[string]any)
	if versions["ponderChat"] != "v0.4.0" || versions["ponderOps"] != "ops/v0.1.0" || versions["ponderChatUpdateAvailable"] != "v0.5.0" {
		t.Errorf("versions = %v", versions)
	}
	if _, ok := versions["ponderOpsUpdateAvailable"]; ok {
		t.Error("ponderOpsUpdateAvailable should be omitted when up to date")
	}
	host := doc["host"].(map[string]any)
	for _, key := range []string{"diskUsedPercent", "diskFreeBytes", "diskTotalBytes", "memUsedPercent", "memAvailableBytes", "memTotalBytes", "loadAvg1", "uptimeSeconds"} {
		if _, ok := host[key]; !ok {
			t.Errorf("host lacks %q", key)
		}
	}
	database := doc["database"].(map[string]any)
	if database["ok"] != true || database["sizeBytes"] != float64(1) || database["activeRuns"] != float64(2) {
		t.Errorf("database = %v", database)
	}
	ponder := doc["ponder"].(map[string]any)
	for _, key := range []string{"reachable", "draining", "activeRuns", "dbOk", "workerLockHeld", "pythonReady", "webBuildPresent", "s3Enabled", "uptimeSeconds"} {
		if _, ok := ponder[key]; !ok {
			t.Errorf("ponder lacks %q", key)
		}
	}
	services := doc["services"].([]any)
	if len(services) != 4 || services[0].(map[string]any)["name"] != "ponder-chat" {
		t.Errorf("services = %v", services)
	}
	if doc["instance"].(map[string]any)["id"] != "acme" {
		t.Errorf("instance = %v", doc["instance"])
	}
}

func TestOverviewReportsStoreErrors(t *testing.T) {
	c := &Collector{
		Config:   testConfig(t, "http://127.0.0.1:1"),
		ProcRoot: t.TempDir(),
		StatFS:   func(string) (DiskUsage, error) { return DiskUsage{}, nil },
		Run:      func(context.Context, string, ...string) ([]byte, error) { return nil, nil },
	}
	if _, err := c.Overview(context.Background(), fakeStore{err: errors.New("disk I/O")}, "dev", UpdateInfo{}); err == nil {
		t.Error("no error for a failing ops.db")
	}
	snap, err := c.Overview(context.Background(), fakeStore{}, "dev", UpdateInfo{})
	if err != nil {
		t.Fatal(err)
	}
	if snap.Ponder.Reachable || snap.Database.OK {
		t.Errorf("down app and DB should be reported in the snapshot: %+v", snap)
	}
}
