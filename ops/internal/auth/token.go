package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// SessionCookie is the token-mode browser session cookie.
const SessionCookie = "ponder_ops_session"

const (
	sessionTTL = 12 * time.Hour
	// PasswordActor is the actor label for browser sessions.
	PasswordActor = "admin"

	loginMaxFailures = 5
	loginWindow      = 15 * time.Minute
	// At most this many Argon2id checks (64 MiB each) run at once.
	maxConcurrentVerifies = 2
)

type tokenAuth struct {
	passwordHash string
	tokenHashes  [][]byte // decoded sha256 digests
	sessionMAC   []byte
	now          func() time.Time
	limiter      *loginLimiter
	verifySlots  chan struct{}
}

func newTokenAuth(cfg config.AuthConfig, o options) (*tokenAuth, error) {
	t := &tokenAuth{
		passwordHash: cfg.PasswordHash,
		now:          o.now,
		limiter:      &loginLimiter{now: o.now, entries: map[string]*loginEntry{}},
		verifySlots:  make(chan struct{}, maxConcurrentVerifies),
	}
	for _, h := range cfg.APITokenHashes {
		digest, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(h)))
		if err != nil || len(digest) != sha256.Size {
			return nil, errors.New("auth: api_token_hashes must hold sha256 hex digests")
		}
		t.tokenHashes = append(t.tokenHashes, digest)
	}
	// Bind sessions to the current password hash: changing the password
	// signs every existing session out.
	mac := hmac.New(sha256.New, o.sessionKey)
	mac.Write([]byte("ponder-ops session v1\x00" + cfg.PasswordHash))
	t.sessionMAC = mac.Sum(nil)
	return t, nil
}

func (t *tokenAuth) authenticate(r *http.Request) (string, error) {
	if header := r.Header.Get("Authorization"); header != "" {
		scheme, token, ok := strings.Cut(header, " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" {
			return "", errUnauthenticated
		}
		return t.matchBearer(strings.TrimSpace(token))
	}
	c, err := r.Cookie(SessionCookie)
	if err != nil {
		return "", errUnauthenticated
	}
	return t.verifySession(c.Value)
}

// matchBearer compares the token's digest against every configured digest
// in constant time, without stopping at the first match.
func (t *tokenAuth) matchBearer(token string) (string, error) {
	sum := sha256.Sum256([]byte(token))
	matched := 0
	for _, h := range t.tokenHashes {
		matched |= subtle.ConstantTimeCompare(sum[:], h)
	}
	if matched != 1 {
		return "", errUnauthenticated
	}
	return "token:" + hex.EncodeToString(sum[:4]), nil
}

type sessionPayload struct {
	Subject  string `json:"sub"`
	IssuedAt int64  `json:"iat"`
	Expires  int64  `json:"exp"`
}

func (t *tokenAuth) signSession(actor string) (string, time.Time) {
	now := t.now()
	exp := now.Add(sessionTTL)
	payload, _ := json.Marshal(sessionPayload{Subject: actor, IssuedAt: now.Unix(), Expires: exp.Unix()})
	body := base64.RawURLEncoding.EncodeToString(payload)
	return body + "." + base64.RawURLEncoding.EncodeToString(t.mac(body)), exp
}

func (t *tokenAuth) verifySession(value string) (string, error) {
	body, sig, ok := strings.Cut(value, ".")
	if !ok {
		return "", errUnauthenticated
	}
	got, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !hmac.Equal(got, t.mac(body)) {
		return "", errUnauthenticated
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return "", errUnauthenticated
	}
	var p sessionPayload
	if err := json.Unmarshal(raw, &p); err != nil || p.Subject == "" {
		return "", errUnauthenticated
	}
	now := t.now().Unix()
	if now >= p.Expires || p.IssuedAt > now+60 {
		return "", errUnauthenticated
	}
	return p.Subject, nil
}

func (t *tokenAuth) mac(body string) []byte {
	m := hmac.New(sha256.New, t.sessionMAC)
	m.Write([]byte(body))
	return m.Sum(nil)
}

// --- login page ------------------------------------------------------------

type loginPage struct {
	Next     string
	Error    string
	Disabled bool
}

func (t *tokenAuth) serveLogin(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		next := safeNext(r.URL.Query().Get("next"))
		if c, err := r.Cookie(SessionCookie); err == nil {
			if _, err := t.verifySession(c.Value); err == nil {
				http.Redirect(w, r, next, http.StatusSeeOther)
				return
			}
		}
		t.renderLogin(w, http.StatusOK, loginPage{Next: next, Disabled: t.passwordHash == ""})
	case http.MethodPost:
		t.handleLoginPost(w, r)
	default:
		w.Header().Set("Allow", "GET, HEAD, POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (t *tokenAuth) handleLoginPost(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "cross-origin login refused", http.StatusForbidden)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	next := safeNext(r.PostForm.Get("next"))
	if t.passwordHash == "" {
		t.renderLogin(w, http.StatusForbidden, loginPage{Next: next, Disabled: true})
		return
	}

	// Take a verify slot before the rate-limit check, so a burst of parallel
	// guesses cannot all pass the check before the first failure is counted.
	select {
	case t.verifySlots <- struct{}{}:
	case <-r.Context().Done():
		return
	}
	defer func() { <-t.verifySlots }()

	ip := clientIP(r)
	if wait := t.limiter.blockedFor(ip); wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		t.renderLogin(w, http.StatusTooManyRequests, loginPage{Next: next, Error: "Too many failed attempts. Try again later."})
		return
	}

	password := r.PostForm.Get("password")
	ok, err := config.VerifyPassword(password, t.passwordHash)
	if err != nil || !ok || password == "" {
		t.limiter.fail(ip)
		t.renderLogin(w, http.StatusUnauthorized, loginPage{Next: next, Error: "Wrong password."})
		return
	}
	t.limiter.reset(ip)

	value, exp := t.signSession(PasswordActor)
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    value,
		Path:     "/",
		Expires:  exp,
		MaxAge:   int(sessionTTL.Seconds()),
		HttpOnly: true,
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})
	http.Redirect(w, r, next, http.StatusSeeOther)
}

func (t *tokenAuth) serveLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})
	http.Redirect(w, r, LoginPath, http.StatusSeeOther)
}

func (t *tokenAuth) renderLogin(w http.ResponseWriter, status int, page loginPage) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	h.Set("X-Frame-Options", "DENY")
	w.WriteHeader(status)
	_ = loginTemplate.Execute(w, page)
}

// safeNext keeps redirects on this site: only absolute local paths.
func safeNext(next string) string {
	if next == "" || !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, "/\\") {
		return "/"
	}
	if u, err := url.Parse(next); err != nil || u.Host != "" || u.Scheme != "" {
		return "/"
	}
	if strings.HasPrefix(next, LoginPath) {
		return "/"
	}
	return next
}

// sameOrigin refuses cross-site form posts (login CSRF). Requests without
// Origin (old browsers, curl) are allowed; SameSite=Lax covers the rest.
func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && strings.EqualFold(u.Host, r.Host)
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// clientIP is the TCP peer address. Forwarded headers are not trusted: behind
// a local proxy every attempt shares one bucket, which is the safe default.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// --- rate limiting ---------------------------------------------------------

type loginEntry struct {
	failures    int
	windowStart time.Time
}

// loginLimiter allows loginMaxFailures failed logins per IP per loginWindow.
type loginLimiter struct {
	now     func() time.Time
	mu      sync.Mutex
	entries map[string]*loginEntry
}

func (l *loginLimiter) blockedFor(ip string) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	e, ok := l.entries[ip]
	if !ok {
		return 0
	}
	elapsed := l.now().Sub(e.windowStart)
	if elapsed >= loginWindow {
		delete(l.entries, ip)
		return 0
	}
	if e.failures >= loginMaxFailures {
		return loginWindow - elapsed
	}
	return 0
}

func (l *loginLimiter) fail(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.entries) > 10_000 {
		for k, e := range l.entries {
			if now.Sub(e.windowStart) >= loginWindow {
				delete(l.entries, k)
			}
		}
	}
	e, ok := l.entries[ip]
	if !ok || now.Sub(e.windowStart) >= loginWindow {
		e = &loginEntry{windowStart: now}
		l.entries[ip] = e
	}
	e.failures++
}

func (l *loginLimiter) reset(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, ip)
}

// --- keys and tokens -------------------------------------------------------

// LoadOrCreateSessionKey reads the session signing key at path, creating a
// random 32-byte key (mode 0600) when the file does not exist, so sessions
// survive restarts.
func LoadOrCreateSessionKey(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err == nil {
		key, err := hex.DecodeString(strings.TrimSpace(string(data)))
		if err != nil || len(key) < 32 {
			return nil, fmt.Errorf("session key %s is malformed", path)
		}
		return key, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read session key: %w", err)
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, fmt.Errorf("create session key: %w", err)
	}
	if _, err := f.WriteString(hex.EncodeToString(key) + "\n"); err != nil {
		_ = f.Close()
		return nil, err
	}
	return key, f.Close()
}

// GenerateAPIToken returns a new random bearer token ("pops_...") and the
// sha256 hex digest to put in auth.api_token_hashes.
func GenerateAPIToken() (token, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	token = "pops_" + base64.RawURLEncoding.EncodeToString(b)
	return token, config.HashAPIToken(token), nil
}

var loginTemplate = template.Must(template.New("login").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in · ponder-ops</title>
<style>
  :root { color-scheme: light dark; --bg: #f7f7f8; --card: #fff; --fg: #18181b; --muted: #71717a; --border: #e4e4e7; --accent: #18181b; --accent-fg: #fff; --error: #b91c1c; }
  @media (prefers-color-scheme: dark) { :root { --bg: #09090b; --card: #18181b; --fg: #fafafa; --muted: #a1a1aa; --border: #27272a; --accent: #fafafa; --accent-fg: #18181b; --error: #f87171; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 360px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 28px; }
  h1 { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
  p { margin: 0 0 20px; color: var(--muted); }
  label { display: block; margin-bottom: 6px; font-weight: 500; }
  input { width: 100%; padding: 9px 11px; border: 1px solid var(--border); border-radius: 8px; background: transparent; color: inherit; font: inherit; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { width: 100%; margin-top: 16px; padding: 9px 12px; border: 0; border-radius: 8px; background: var(--accent); color: var(--accent-fg); font: inherit; font-weight: 500; cursor: pointer; }
  .error { margin: 0 0 16px; color: var(--error); }
</style>
</head>
<body>
<main>
  <h1>ponder-ops</h1>
  {{if .Disabled}}
  <p>Password sign-in is not configured. Use an API token, or set <code>auth.password_hash</code>.</p>
  {{else}}
  <p>Sign in to the ops console.</p>
  {{if .Error}}<p class="error" role="alert">{{.Error}}</p>{{end}}
  <form method="post" action="/auth/login">
    <input type="hidden" name="next" value="{{.Next}}">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Sign in</button>
  </form>
  {{end}}
</main>
</body>
</html>
`))
