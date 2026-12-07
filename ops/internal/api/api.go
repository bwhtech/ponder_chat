// Package api is ponder-ops's HTTP surface: the JSON API under /api/*, the
// SSE streams for deploys and logs, and the embedded console (SPA). Every
// route except /healthz and the login routes sits behind auth.Middleware.
//
// The handler depends on small interfaces, so each route is tested with
// fakes; main wires the real managers (docs/ops-console-plan.md, "HTTP API").
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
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

// Store is the part of *store.Store the API reads.
type Store interface {
	sysinfo.OverviewStore
	Ping(ctx context.Context) error
	ListDeployRuns(ctx context.Context, limit int) ([]store.DeployRun, error)
	GetDeployRun(ctx context.Context, id string) (store.DeployRun, error)
	ListSentinelEvents(ctx context.Context, limit int) ([]store.SentinelEvent, error)
}

// OverviewCollector builds GET /api/overview. *sysinfo.Collector is one.
type OverviewCollector interface {
	Overview(ctx context.Context, st sysinfo.OverviewStore, opsVersion string, updates sysinfo.UpdateInfo) (*sysinfo.OverviewSnapshot, error)
}

// Backups is the part of *backup.Manager the API uses.
type Backups interface {
	ListBackups(ctx context.Context) (*backup.BackupInventory, error)
	StartRun(ctx context.Context, trigger, releaseVersion string) (*store.BackupRun, error)
	StartRestoreTest(ctx context.Context, source string) (*store.RestoreTest, error)
	PresignDownload(ctx context.Context, key string) (string, time.Time, error)
	LocalDumpPath(filename string) (string, error)
}

// Releases is the part of *release.Manager the API uses.
type Releases interface {
	ListReleases(ctx context.Context) (*release.ReleaseList, error)
	StartDeploy(ctx context.Context, actor string, req release.DeployRequest) (*store.DeployRun, error)
	Rollback(ctx context.Context, actor, releaseName string) (*store.DeployRun, error)
	MigrationWarning(ctx context.Context, releaseName string) string
	SelfUpdate(ctx context.Context, actor, version string) (*store.DeployRun, error)
	Subscribe(deployID string) (<-chan store.DeployRun, func())
}

// Alerts sends the sentinel's test alert. *sentinel.Sentinel is one.
type Alerts interface {
	SendTestAlert(ctx context.Context, actor string) (sentinel.TestAlertResult, error)
}

// LogStreamer streams journald entries. *logs.Streamer is one.
type LogStreamer interface {
	Stream(ctx context.Context, opts logs.StreamOptions) (<-chan logs.LogEntry, error)
}

// UpdateSource answers which newer releases exist without blocking.
// *UpdateChecker is one.
type UpdateSource interface {
	Get() sysinfo.UpdateInfo
}

// Deps wires a Handler. Everything except Updates, WebFS, DevWeb,
// PonderVersion and Logger is required.
type Deps struct {
	Auth     *auth.Authenticator
	Config   *config.Config
	Store    Store
	Overview OverviewCollector
	Backups  Backups
	Releases Releases
	Alerts   Alerts
	Logs     LogStreamer

	// Updates feeds the overview's "update available" fields; nil leaves
	// them empty.
	Updates UpdateSource
	// Version is this ponder-ops build's version.
	Version string
	// PonderVersion returns the running Ponder Chat version, recorded on
	// manual backups; "" when unknown.
	PonderVersion func(ctx context.Context) string

	// WebFS is the built console; nil uses DevWeb or must be set by main.
	WebFS fs.FS
	// DevWeb is a Vite dev server URL to proxy pages to, or a directory of a
	// built console to serve from disk. Empty serves WebFS.
	DevWeb string

	// KeepAlive is the SSE comment interval; default 15s.
	KeepAlive time.Duration
	Logger    *slog.Logger
}

// Handler serves ponder-ops. Register CloseStreams with
// http.Server.RegisterOnShutdown so SSE streams end on shutdown.
type Handler struct {
	d       Deps
	log     *slog.Logger
	root    http.Handler
	closing chan struct{}
	once    sync.Once
}

// NewHandler checks deps and builds the routes.
func NewHandler(d Deps) (*Handler, error) {
	switch {
	case d.Auth == nil, d.Config == nil, d.Store == nil, d.Overview == nil,
		d.Backups == nil, d.Releases == nil, d.Alerts == nil, d.Logs == nil:
		return nil, errors.New("api: Auth, Config, Store, Overview, Backups, Releases, Alerts and Logs are required")
	}
	if d.KeepAlive <= 0 {
		d.KeepAlive = 15 * time.Second
	}
	if d.PonderVersion == nil {
		d.PonderVersion = func(context.Context) string { return "" }
	}
	h := &Handler{d: d, log: d.Logger, closing: make(chan struct{})}
	if h.log == nil {
		h.log = slog.Default()
	}
	web, err := h.webHandler()
	if err != nil {
		return nil, err
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET "+auth.HealthPath, h.healthz)
	mux.Handle(auth.LoginPath, d.Auth.LoginHandler())
	mux.Handle(auth.LogoutPath, d.Auth.LogoutHandler())

	mux.Handle("GET /api/me", d.Auth.MeHandler())
	mux.HandleFunc("GET /api/instance", h.instance)
	mux.HandleFunc("GET /api/overview", h.overview)

	mux.HandleFunc("GET /api/backups", h.listBackups)
	mux.HandleFunc("POST /api/backups/run", h.runBackup)
	mux.HandleFunc("POST /api/backups/restore-test", h.restoreTest)
	mux.HandleFunc("POST /api/backups/download", h.downloadBackup)
	mux.HandleFunc("GET /api/backups/local/{filename}", h.localBackup)

	mux.HandleFunc("GET /api/releases", h.listReleases)
	mux.HandleFunc("POST /api/releases/deploy", h.deploy)
	mux.HandleFunc("POST /api/releases/rollback", h.rollback)
	mux.HandleFunc("POST /api/releases/self-update", h.selfUpdate)

	mux.HandleFunc("GET /api/deploys", h.listDeploys)
	mux.HandleFunc("GET /api/deploys/{id}/stream", h.deployStream)

	mux.HandleFunc("GET /api/sentinel/events", h.sentinelEvents)
	mux.HandleFunc("POST /api/sentinel/test-alert", h.testAlert)

	mux.HandleFunc("GET /api/logs/stream", h.logStream)

	// /api misses are always JSON, never the SPA's index.html.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.HandleFunc("/api", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.Handle("/", web)

	h.root = securityHeaders(d.Auth.Middleware(rejectCrossSite(mux)))
	return h, nil
}

// ServeHTTP implements http.Handler.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) { h.root.ServeHTTP(w, r) }

// CloseStreams ends every open SSE stream. http.Server.Shutdown does not
// cancel running requests, so main registers it with RegisterOnShutdown.
func (h *Handler) CloseStreams() { h.once.Do(func() { close(h.closing) }) }

func (h *Handler) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := h.d.Store.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "ops.db unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": h.d.Version})
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	var updates sysinfo.UpdateInfo
	if h.d.Updates != nil {
		updates = h.d.Updates.Get()
	}
	snap, err := h.d.Overview.Overview(r.Context(), h.d.Store, h.d.Version, updates)
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (h *Handler) sentinelEvents(w http.ResponseWriter, r *http.Request) {
	limit, err := queryInt(r, "limit", 100, 1, 500)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	events, err := h.d.Store.ListSentinelEvents(r.Context(), limit)
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	checks, err := h.d.Store.ListSentinelChecks(r.Context())
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": nonNil(events), "checks": nonNil(checks)})
}

func (h *Handler) testAlert(w http.ResponseWriter, r *http.Request) {
	res, err := h.d.Alerts.SendTestAlert(r.Context(), auth.ActorFromContext(r.Context()))
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// internalError logs err and answers 500 with its message. ponder-ops is an
// operator console: the message helps more than it leaks.
func (h *Handler) internalError(w http.ResponseWriter, r *http.Request, err error) {
	h.log.Error("api error", "method", r.Method, "path", r.URL.Path, "err", err)
	writeError(w, http.StatusInternalServerError, err.Error())
}

// securityHeaders sets headers every response carries.
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

// rejectCrossSite refuses state-changing /api requests that a browser marks
// as coming from another site (Sec-Fetch-Site), on top of SameSite cookies.
// API clients that send no Sec-Fetch-Site header are not affected.
func rejectCrossSite(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			switch r.Header.Get("Sec-Fetch-Site") {
			case "cross-site", "same-site":
				writeError(w, http.StatusForbidden, "cross-site request refused")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

// maxBody bounds JSON request bodies.
const maxBody = 64 << 10

// decodeBody reads an optional JSON body into dst. An empty body leaves dst
// as it is.
func decodeBody(w http.ResponseWriter, r *http.Request, dst any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return fmt.Errorf("invalid JSON body: %w", err)
	}
	if dec.More() {
		return errors.New("invalid JSON body: more than one value")
	}
	return nil
}

// queryInt reads an integer query parameter, def when absent, capped at hi.
func queryInt(r *http.Request, name string, def, lo, hi int) (int, error) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < lo {
		return 0, fmt.Errorf("%s must be a whole number of at least %d", name, lo)
	}
	return min(n, hi), nil
}

// nonNil turns a nil slice into an empty one, so JSON has [] not null.
func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}
