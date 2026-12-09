package auth

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// serve runs req through a.Middleware in front of a handler that echoes the
// actor, and returns the status and actor.
func serve(a *Authenticator, req *http.Request) (int, string) {
	rec := httptest.NewRecorder()
	a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, ActorFromContext(r.Context()))
	})).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return rec.Code, ""
	}
	return rec.Code, rec.Body.String()
}

type fakeWhoIs map[string]string

func (f fakeWhoIs) WhoIs(_ context.Context, remoteAddr string) (string, error) {
	if login, ok := f[remoteAddr]; ok {
		return login, nil
	}
	return "", errors.New("no such peer")
}

func TestNewRejectsUnknownMode(t *testing.T) {
	for _, mode := range []string{"", "basic"} {
		if _, err := New(config.AuthConfig{Mode: mode}); err == nil {
			t.Errorf("mode %q accepted", mode)
		}
	}
}

func TestMiddlewareAllowsPublicPathsWithoutAuth(t *testing.T) {
	a, err := New(config.AuthConfig{Mode: config.AuthModeTailscale}, WithWhoIsClient(fakeWhoIs{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/healthz", "/auth/login", "/auth/logout"} {
		status, actor := serve(a, httptest.NewRequest(http.MethodGet, path, nil))
		if status != http.StatusOK || actor != "" {
			t.Errorf("%s = %d %q", path, status, actor)
		}
	}
	// Prefix tricks are not public.
	for _, path := range []string{"/healthz/../api/overview", "/healthzx", "/auth/login/x"} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.URL.Path = path
		if status, _ := serve(a, req); status != http.StatusUnauthorized {
			t.Errorf("%s = %d, want 401", path, status)
		}
	}
}

func TestMiddlewareReturnsJSON401(t *testing.T) {
	a, err := New(config.AuthConfig{Mode: config.AuthModeTailscale}, WithWhoIsClient(fakeWhoIs{}))
	if err != nil {
		t.Fatal(err)
	}
	// Even a browser page load gets JSON outside token mode: there is no
	// login page to send it to.
	req := httptest.NewRequest(http.MethodGet, "/backups", nil)
	req.Header.Set("Accept", "text/html")
	rec := httptest.NewRecorder()
	a.Middleware(http.NotFoundHandler()).ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("status = %d, type = %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	var body map[string]string
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil || body["error"] != "unauthorized" {
		t.Errorf("body = %v, %v", body, err)
	}
}

func TestMeHandler(t *testing.T) {
	a, err := New(config.AuthConfig{Mode: config.AuthModeTailscale}, WithWhoIsClient(fakeWhoIs{"100.64.0.5:1234": "ops@acme.org"}))
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.RemoteAddr = "100.64.0.5:1234"
	rec := httptest.NewRecorder()
	a.Middleware(a.MeHandler()).ServeHTTP(rec, req)
	var body map[string]string
	_ = json.NewDecoder(rec.Body).Decode(&body)
	if rec.Code != http.StatusOK || body["actor"] != "ops@acme.org" || body["authMode"] != "tailscale" {
		t.Errorf("me = %d %v", rec.Code, body)
	}
}

func TestLoginRoutesAre404OutsideTokenMode(t *testing.T) {
	a, err := New(config.AuthConfig{Mode: config.AuthModeTailscale}, WithWhoIsClient(fakeWhoIs{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range []http.Handler{a.LoginHandler(), a.LogoutHandler()} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth/login", nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("status = %d", rec.Code)
		}
	}
}

// --- tailscale ---------------------------------------------------------------

func TestTailscale(t *testing.T) {
	whois := fakeWhoIs{
		"100.64.0.5:41000":         "Ops@Acme.org",
		"100.64.0.6:41000":         "intern@acme.org",
		"100.64.0.9:41000":         "tagged-devices",
		"[fd7a:115c:a1e0::5]:4100": "ops@acme.org",
	}
	open, err := New(config.AuthConfig{Mode: config.AuthModeTailscale}, WithWhoIsClient(whois))
	if err != nil {
		t.Fatal(err)
	}
	restricted, err := New(config.AuthConfig{Mode: config.AuthModeTailscale, TailscaleAllowedUsers: []string{" ops@acme.org "}}, WithWhoIsClient(whois))
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name       string
		auth       *Authenticator
		remote     string
		header     string
		wantActor  string
		wantStatus int
	}{
		{"whois user", open, "100.64.0.5:41000", "", "ops@acme.org", 200},
		{"whois ipv6 user", open, "[fd7a:115c:a1e0::5]:4100", "", "ops@acme.org", 200},
		{"any tailnet user when no allowlist", open, "100.64.0.6:41000", "", "intern@acme.org", 200},
		{"allowlisted user", restricted, "100.64.0.5:41000", "", "ops@acme.org", 200},
		{"user not in allowlist", restricted, "100.64.0.6:41000", "", "", 401},
		{"tagged node", open, "100.64.0.9:41000", "", "", 401},
		{"unknown peer", open, "100.64.0.7:41000", "", "", 401},
		{"remote peer spoofs serve header", open, "100.64.0.7:41000", "ops@acme.org", "", 401},
		{"remote header ignored in favour of whois", restricted, "100.64.0.6:41000", "ops@acme.org", "", 401},
		{"tailscale serve on 127.0.0.1", open, "127.0.0.1:52000", "ops@acme.org", "ops@acme.org", 200},
		{"tailscale serve on ::1", restricted, "[::1]:52000", "OPS@acme.org", "ops@acme.org", 200},
		{"serve header for user outside allowlist", restricted, "127.0.0.1:52000", "intern@acme.org", "", 401},
		{"loopback without serve header", open, "127.0.0.1:52000", "", "", 401},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
			req.RemoteAddr = tc.remote
			if tc.header != "" {
				req.Header.Set(TailscaleUserLoginHeader, tc.header)
			}
			status, actor := serve(tc.auth, req)
			if status != tc.wantStatus || actor != tc.wantActor {
				t.Fatalf("got %d %q, want %d %q", status, actor, tc.wantStatus, tc.wantActor)
			}
		})
	}
}

func TestLocalAPIWhoIsOverUnixSocket(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "tailscaled.sock")
	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Skipf("unix sockets unavailable: %v", err)
	}
	var gotHost, gotAddr string
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHost, gotAddr = r.Host, r.URL.Query().Get("addr")
		if r.URL.Path != "/localapi/v0/whois" {
			http.NotFound(w, r)
			return
		}
		if gotAddr != "100.64.0.5:41000" {
			http.Error(w, "no match for IP:port", http.StatusNotFound)
			return
		}
		_, _ = io.WriteString(w, `{"Node":{"Name":"laptop.tail.ts.net."},"UserProfile":{"ID":1,"LoginName":"ops@acme.org","DisplayName":"Ops"}}`)
	})}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	client := NewLocalAPIWhoIs(socket)
	login, err := client.WhoIs(context.Background(), "100.64.0.5:41000")
	if err != nil || login != "ops@acme.org" {
		t.Fatalf("WhoIs = %q, %v", login, err)
	}
	if gotHost != "local-tailscaled.sock" {
		t.Errorf("Host = %q", gotHost)
	}
	if _, err := client.WhoIs(context.Background(), "100.64.0.6:41000"); err == nil {
		t.Error("unknown peer resolved")
	}
	if _, err := NewLocalAPIWhoIs(filepath.Join(t.TempDir(), "missing.sock")).WhoIs(context.Background(), "1.2.3.4:5"); err == nil {
		t.Error("missing socket did not fail")
	}
}
