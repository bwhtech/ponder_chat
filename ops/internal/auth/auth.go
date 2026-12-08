// Package auth authenticates every ponder-ops request with one of three
// modes (cloudflare_access, tailscale, token) and attaches the caller's
// Actor label to the request context.
package auth

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// Paths that never require authentication.
const (
	HealthPath = "/healthz"
	LoginPath  = "/auth/login"
	LogoutPath = "/auth/logout"
)

var errUnauthenticated = errors.New("unauthenticated")

// verifier authenticates one request and returns its actor label.
type verifier interface {
	authenticate(r *http.Request) (string, error)
}

// Authenticator is the configured auth mode.
type Authenticator struct {
	mode     string
	verifier verifier
	token    *tokenAuth // set only in token mode
}

type options struct {
	httpClient  *http.Client
	whois       WhoIsClient
	now         func() time.Time
	sessionKey  []byte
	jwksRefresh time.Duration
}

// Option customises New.
type Option func(*options)

// WithHTTPClient sets the client used to fetch Cloudflare Access JWKS.
func WithHTTPClient(c *http.Client) Option { return func(o *options) { o.httpClient = c } }

// WithWhoIsClient replaces the Tailscale LocalAPI client.
func WithWhoIsClient(c WhoIsClient) Option { return func(o *options) { o.whois = c } }

// WithClock sets the time source (tests).
func WithClock(now func() time.Time) Option { return func(o *options) { o.now = now } }

// WithSessionKey sets the secret that signs token-mode session cookies. It
// must be at least 32 bytes. Without it, a random per-process key is used and
// sessions end when ponder-ops restarts (see LoadOrCreateSessionKey).
func WithSessionKey(key []byte) Option { return func(o *options) { o.sessionKey = key } }

// WithJWKSMinRefresh sets how often an unknown key ID may trigger a JWKS
// refetch (default 30s).
func WithJWKSMinRefresh(d time.Duration) Option { return func(o *options) { o.jwksRefresh = d } }

// New builds the Authenticator for cfg.Mode.
func New(cfg config.AuthConfig, opts ...Option) (*Authenticator, error) {
	o := options{
		httpClient:  &http.Client{Timeout: 10 * time.Second},
		now:         time.Now,
		jwksRefresh: 30 * time.Second,
	}
	for _, opt := range opts {
		opt(&o)
	}

	a := &Authenticator{mode: cfg.Mode}
	switch cfg.Mode {
	case config.AuthModeCloudflareAccess:
		if cfg.CFTeamDomain == "" || cfg.CFAudience == "" {
			return nil, errors.New("auth: cloudflare_access needs cf_team_domain and cf_audience")
		}
		a.verifier = newCloudflareVerifier(cfg, o)
	case config.AuthModeTailscale:
		whois := o.whois
		if whois == nil {
			whois = NewLocalAPIWhoIs(DefaultTailscaleSocket)
		}
		a.verifier = newTailscaleVerifier(cfg, whois)
	case config.AuthModeToken:
		if len(o.sessionKey) == 0 {
			o.sessionKey = make([]byte, 32)
			if _, err := rand.Read(o.sessionKey); err != nil {
				return nil, fmt.Errorf("auth: session key: %w", err)
			}
		}
		if len(o.sessionKey) < 32 {
			return nil, errors.New("auth: session key must be at least 32 bytes")
		}
		t, err := newTokenAuth(cfg, o)
		if err != nil {
			return nil, err
		}
		a.token = t
		a.verifier = t
	default:
		return nil, fmt.Errorf("auth: unknown mode %q", cfg.Mode)
	}
	return a, nil
}

// Mode returns the configured auth mode.
func (a *Authenticator) Mode() string { return a.mode }

type actorKey struct{}

// ActorFromContext returns the authenticated actor, or "" when none.
func ActorFromContext(ctx context.Context) string {
	actor, _ := ctx.Value(actorKey{}).(string)
	return actor
}

// WithActor returns ctx carrying actor (tests and internal jobs).
func WithActor(ctx context.Context, actor string) context.Context {
	return context.WithValue(ctx, actorKey{}, actor)
}

func isPublicPath(path string) bool {
	return path == HealthPath || path == LoginPath || path == LogoutPath
}

// Middleware authenticates every request except /healthz and the login and
// logout routes. Failures get 401 JSON, except browser page loads in token
// mode, which are redirected to the login page.
func (a *Authenticator) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isPublicPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		actor, err := a.verifier.authenticate(r)
		if err != nil || actor == "" {
			a.deny(w, r)
			return
		}
		next.ServeHTTP(w, r.WithContext(WithActor(r.Context(), actor)))
	})
}

func (a *Authenticator) deny(w http.ResponseWriter, r *http.Request) {
	if a.mode == config.AuthModeToken && !isAPIPath(r.URL.Path) && wantsHTML(r) {
		target := LoginPath + "?next=" + url.QueryEscape(r.URL.RequestURI())
		http.Redirect(w, r, target, http.StatusSeeOther)
		return
	}
	writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
}

// MeHandler serves {"actor", "authMode"} for the authenticated caller.
func (a *Authenticator) MeHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		actor := ActorFromContext(r.Context())
		if actor == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"actor": actor, "authMode": a.mode})
	})
}

// LoginHandler serves GET and POST /auth/login in token mode, and 404 in
// the other modes.
func (a *Authenticator) LoginHandler() http.Handler {
	if a.token == nil {
		return http.NotFoundHandler()
	}
	return http.HandlerFunc(a.token.serveLogin)
}

// LogoutHandler serves POST /auth/logout in token mode, and 404 in the other
// modes.
func (a *Authenticator) LogoutHandler() http.Handler {
	if a.token == nil {
		return http.NotFoundHandler()
	}
	return http.HandlerFunc(a.token.serveLogout)
}

func isAPIPath(path string) bool {
	return path == "/api" || strings.HasPrefix(path, "/api/")
}

func wantsHTML(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
