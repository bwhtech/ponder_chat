package auth

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

const (
	testPassword = "correct horse battery staple"
	testAPIToken = "pops_test-token-value"
)

var (
	hashOnce     sync.Once
	testPassHash string
)

func passwordHash(t *testing.T) string {
	t.Helper()
	hashOnce.Do(func() {
		h, err := config.HashPassword(testPassword)
		if err != nil {
			panic(err)
		}
		testPassHash = h
	})
	return testPassHash
}

type tokenFixture struct {
	auth    *Authenticator
	handler http.Handler
	now     time.Time
}

func newTokenFixture(t *testing.T) *tokenFixture {
	t.Helper()
	f := &tokenFixture{now: time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)}
	a, err := New(config.AuthConfig{
		Mode:           config.AuthModeToken,
		PasswordHash:   passwordHash(t),
		APITokenHashes: []string{config.HashAPIToken("other-token"), config.HashAPIToken(testAPIToken)},
	}, WithClock(func() time.Time { return f.now }), WithSessionKey([]byte(strings.Repeat("k", 32))))
	if err != nil {
		t.Fatal(err)
	}
	f.auth = a
	mux := http.NewServeMux()
	mux.Handle("/auth/login", a.LoginHandler())
	mux.Handle("/auth/logout", a.LogoutHandler())
	mux.Handle("/api/me", a.MeHandler())
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("console for " + ActorFromContext(r.Context())))
	})
	f.handler = a.Middleware(mux)
	return f
}

func (f *tokenFixture) do(req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	f.handler.ServeHTTP(rec, req)
	return rec
}

func loginRequest(password, next string) *http.Request {
	form := url.Values{"password": {password}, "next": {next}}
	req := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.RemoteAddr = "203.0.113.7:5000"
	return req
}

func sessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, c := range rec.Result().Cookies() {
		if c.Name == SessionCookie {
			return c
		}
	}
	t.Fatalf("no session cookie in %v", rec.Header())
	return nil
}

func TestTokenBrowserIsRedirectedToLogin(t *testing.T) {
	f := newTokenFixture(t)
	req := httptest.NewRequest(http.MethodGet, "/backups?tab=s3", nil)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	rec := f.do(req)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/auth/login?next=%2Fbackups%3Ftab%3Ds3" {
		t.Fatalf("redirect = %d %q", rec.Code, rec.Header().Get("Location"))
	}

	// API calls and non-HTML clients get 401 JSON instead.
	for _, r := range []*http.Request{
		httptest.NewRequest(http.MethodGet, "/api/overview", nil),
		httptest.NewRequest(http.MethodGet, "/backups", nil),
	} {
		r.Header.Set("Accept", "text/html")
		if r.URL.Path == "/backups" {
			r.Header.Set("Accept", "application/json")
		}
		if rec := f.do(r); rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"unauthorized"`) {
			t.Errorf("%s = %d %s", r.URL.Path, rec.Code, rec.Body)
		}
	}
}

func TestTokenLoginPageRenders(t *testing.T) {
	f := newTokenFixture(t)
	rec := f.do(httptest.NewRequest(http.MethodGet, "/auth/login?next=/releases", nil))
	body := rec.Body.String()
	if rec.Code != http.StatusOK || !strings.Contains(body, `type="password"`) || !strings.Contains(body, `value="/releases"`) {
		t.Fatalf("login page = %d\n%s", rec.Code, body)
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Errorf("CSP = %q", csp)
	}
	// next is escaped, never reflected raw.
	rec = f.do(httptest.NewRequest(http.MethodGet, "/auth/login?next="+url.QueryEscape(`/"><script>x</script>`), nil))
	if strings.Contains(rec.Body.String(), "<script>x") {
		t.Error("next reflected unescaped")
	}
}

func TestTokenLoginSetsSessionCookie(t *testing.T) {
	f := newTokenFixture(t)
	req := loginRequest(testPassword, "/releases")
	req.Header.Set("X-Forwarded-Proto", "https")
	rec := f.do(req)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/releases" {
		t.Fatalf("login = %d %q %s", rec.Code, rec.Header().Get("Location"), rec.Body)
	}
	c := sessionCookie(t, rec)
	if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteLaxMode || c.Path != "/" || c.MaxAge != int((12*time.Hour).Seconds()) {
		t.Errorf("cookie flags = %+v", c)
	}

	page := httptest.NewRequest(http.MethodGet, "/", nil)
	page.AddCookie(c)
	if rec := f.do(page); rec.Code != http.StatusOK || rec.Body.String() != "console for admin" {
		t.Fatalf("with cookie = %d %q", rec.Code, rec.Body)
	}

	// Already signed in: the login page bounces to next.
	again := httptest.NewRequest(http.MethodGet, "/auth/login?next=/logs", nil)
	again.AddCookie(c)
	if rec := f.do(again); rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/logs" {
		t.Errorf("signed-in login page = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestTokenCookieNotSecureOverPlainHTTP(t *testing.T) {
	f := newTokenFixture(t)
	if c := sessionCookie(t, f.do(loginRequest(testPassword, "/"))); c.Secure {
		t.Error("Secure set on plain HTTP (SSH tunnel) login")
	}
}

func TestTokenSessionRejectsTamperingAndExpiry(t *testing.T) {
	f := newTokenFixture(t)
	c := sessionCookie(t, f.do(loginRequest(testPassword, "/")))

	check := func(value string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
		req.AddCookie(&http.Cookie{Name: SessionCookie, Value: value})
		return f.do(req).Code
	}
	if got := check(c.Value); got != http.StatusOK {
		t.Fatalf("valid cookie = %d", got)
	}
	body, sig, _ := strings.Cut(c.Value, ".")
	forged := strings.Replace(body, "e", "f", 1) + "." + sig
	for name, value := range map[string]string{
		"forged payload": forged,
		"no signature":   body,
		"empty":          "",
		"garbage":        "abc.def",
	} {
		if got := check(value); got != http.StatusUnauthorized {
			t.Errorf("%s = %d", name, got)
		}
	}

	f.now = f.now.Add(12*time.Hour + time.Second)
	if got := check(c.Value); got != http.StatusUnauthorized {
		t.Errorf("expired cookie = %d", got)
	}
}

func TestTokenSessionsEndWhenPasswordChanges(t *testing.T) {
	f := newTokenFixture(t)
	c := sessionCookie(t, f.do(loginRequest(testPassword, "/")))

	newHash, err := config.HashPassword("a new password")
	if err != nil {
		t.Fatal(err)
	}
	a, err := New(config.AuthConfig{Mode: config.AuthModeToken, PasswordHash: newHash},
		WithClock(func() time.Time { return f.now }), WithSessionKey([]byte(strings.Repeat("k", 32))))
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.AddCookie(c)
	if status, _ := serve(a, req); status != http.StatusUnauthorized {
		t.Errorf("old session after password change = %d", status)
	}
}

func TestTokenWrongPasswordAndRateLimit(t *testing.T) {
	f := newTokenFixture(t)
	for i := 0; i < 5; i++ {
		rec := f.do(loginRequest("wrong", "/"))
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "Wrong password") {
			t.Fatalf("attempt %d = %d", i+1, rec.Code)
		}
		if len(rec.Result().Cookies()) != 0 {
			t.Fatal("cookie set on failed login")
		}
	}
	// Locked out, even with the right password.
	rec := f.do(loginRequest(testPassword, "/"))
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("6th attempt = %d", rec.Code)
	}

	// Another IP is unaffected.
	other := loginRequest(testPassword, "/")
	other.RemoteAddr = "198.51.100.1:6000"
	if rec := f.do(other); rec.Code != http.StatusSeeOther {
		t.Errorf("other IP = %d", rec.Code)
	}

	// The window passes.
	f.now = f.now.Add(15*time.Minute + time.Second)
	if rec := f.do(loginRequest(testPassword, "/")); rec.Code != http.StatusSeeOther {
		t.Errorf("after window = %d", rec.Code)
	}
}

func TestTokenLoginRefusesCrossOriginAndOpenRedirects(t *testing.T) {
	f := newTokenFixture(t)
	req := loginRequest(testPassword, "/")
	req.Header.Set("Origin", "https://evil.example")
	if rec := f.do(req); rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin login = %d", rec.Code)
	}

	for _, next := range []string{"https://evil.example", "//evil.example", `/\evil.example`, "javascript:alert(1)", "/auth/login"} {
		rec := f.do(loginRequest(testPassword, next))
		if loc := rec.Header().Get("Location"); loc != "/" {
			t.Errorf("next %q redirected to %q", next, loc)
		}
	}
}

func TestTokenLogout(t *testing.T) {
	f := newTokenFixture(t)
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/auth/logout", nil)); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET logout = %d", rec.Code)
	}
	rec := f.do(httptest.NewRequest(http.MethodPost, "/auth/logout", nil))
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/auth/login" {
		t.Fatalf("logout = %d", rec.Code)
	}
	if c := sessionCookie(t, rec); c.MaxAge >= 0 || c.Value != "" {
		t.Errorf("logout cookie = %+v", c)
	}
}

func TestTokenBearer(t *testing.T) {
	f := newTokenFixture(t)
	cases := []struct {
		header     string
		wantStatus int
		wantActor  string
	}{
		{"Bearer " + testAPIToken, 200, "token:" + config.HashAPIToken(testAPIToken)[:8]},
		{"bearer " + testAPIToken, 200, "token:" + config.HashAPIToken(testAPIToken)[:8]},
		{"Bearer other-token", 200, "token:" + config.HashAPIToken("other-token")[:8]},
		{"Bearer wrong-token", 401, ""},
		{"Bearer ", 401, ""},
		{"Basic " + testAPIToken, 401, ""},
		{testAPIToken, 401, ""},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
		req.Header.Set("Authorization", tc.header)
		status, actor := serve(f.auth, req)
		if status != tc.wantStatus || actor != tc.wantActor {
			t.Errorf("%q = %d %q, want %d %q", tc.header, status, actor, tc.wantStatus, tc.wantActor)
		}
	}

	// A bad Authorization header is not rescued by a valid cookie.
	c := sessionCookie(t, f.do(loginRequest(testPassword, "/")))
	req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Authorization", "Bearer wrong-token")
	req.AddCookie(c)
	if status, _ := serve(f.auth, req); status != http.StatusUnauthorized {
		t.Errorf("bad bearer + good cookie = %d", status)
	}
}

func TestTokenModeWithOnlyAPITokens(t *testing.T) {
	a, err := New(config.AuthConfig{Mode: config.AuthModeToken, APITokenHashes: []string{config.HashAPIToken(testAPIToken)}})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	a.LoginHandler().ServeHTTP(rec, loginRequest("anything", "/"))
	if rec.Code != http.StatusForbidden {
		t.Errorf("password login without hash = %d", rec.Code)
	}
}

func TestNewRejectsShortSessionKeyAndBadTokenHash(t *testing.T) {
	if _, err := New(config.AuthConfig{Mode: config.AuthModeToken, PasswordHash: passwordHash(t)}, WithSessionKey([]byte("short"))); err == nil {
		t.Error("short session key accepted")
	}
	if _, err := New(config.AuthConfig{Mode: config.AuthModeToken, APITokenHashes: []string{"xyz"}}); err == nil {
		t.Error("bad token hash accepted")
	}
}

func TestLoadOrCreateSessionKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session.key")
	first, err := LoadOrCreateSessionKey(path)
	if err != nil || len(first) != 32 {
		t.Fatalf("create = %d bytes, %v", len(first), err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, %v", info.Mode(), err)
	}
	second, err := LoadOrCreateSessionKey(path)
	if err != nil || string(first) != string(second) {
		t.Error("key not reused across restarts")
	}
	if err := os.WriteFile(path, []byte("nothex"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadOrCreateSessionKey(path); err == nil {
		t.Error("malformed key accepted")
	}
}

func TestGenerateAPIToken(t *testing.T) {
	token, hash, err := GenerateAPIToken()
	if err != nil || !strings.HasPrefix(token, "pops_") || len(token) < 40 || hash != config.HashAPIToken(token) {
		t.Fatalf("token = %q hash = %q err = %v", token, hash, err)
	}
	other, _, _ := GenerateAPIToken()
	if other == token {
		t.Error("tokens repeat")
	}
}
