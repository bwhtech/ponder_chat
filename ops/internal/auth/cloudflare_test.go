package auth

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

const testAudience = "aud-ponder-ops"

// fakeAccess is a Cloudflare Access team domain serving a JWKS whose keys
// tests can rotate.
type fakeAccess struct {
	server  *httptest.Server
	fetches atomic.Int32
	mu      sync.Mutex
	keys    map[string]crypto.PublicKey
}

func newFakeAccess(t *testing.T) *fakeAccess {
	t.Helper()
	f := &fakeAccess{keys: map[string]crypto.PublicKey{}}
	f.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cdn-cgi/access/certs" {
			http.NotFound(w, r)
			return
		}
		f.fetches.Add(1)
		f.mu.Lock()
		defer f.mu.Unlock()
		keys := []map[string]string{}
		for kid, pub := range f.keys {
			keys = append(keys, toJWK(kid, pub))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": keys, "public_cert": map[string]string{}})
	}))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeAccess) setKeys(keys map[string]crypto.PublicKey) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.keys = keys
}

func (f *fakeAccess) team() string { return f.server.URL }

func toJWK(kid string, pub crypto.PublicKey) map[string]string {
	b64 := base64.RawURLEncoding.EncodeToString
	switch k := pub.(type) {
	case *rsa.PublicKey:
		return map[string]string{"kid": kid, "kty": "RSA", "alg": "RS256", "use": "sig", "n": b64(k.N.Bytes()), "e": b64(big.NewInt(int64(k.E)).Bytes())}
	case *ecdsa.PublicKey:
		x, y := make([]byte, 32), make([]byte, 32)
		k.X.FillBytes(x)
		k.Y.FillBytes(y)
		return map[string]string{"kid": kid, "kty": "EC", "alg": "ES256", "use": "sig", "crv": "P-256", "x": b64(x), "y": b64(y)}
	}
	panic("unsupported key")
}

var (
	rsaKeyOnce sync.Once
	rsaKeyA    *rsa.PrivateKey
	rsaKeyB    *rsa.PrivateKey
)

func rsaKeys(t *testing.T) (*rsa.PrivateKey, *rsa.PrivateKey) {
	t.Helper()
	rsaKeyOnce.Do(func() {
		var err error
		if rsaKeyA, err = rsa.GenerateKey(rand.Reader, 2048); err != nil {
			panic(err)
		}
		if rsaKeyB, err = rsa.GenerateKey(rand.Reader, 2048); err != nil {
			panic(err)
		}
	})
	return rsaKeyA, rsaKeyB
}

func ecKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

type tokenSpec struct {
	method jwt.SigningMethod
	key    crypto.PrivateKey
	kid    string
	claims jwt.MapClaims
}

func sign(t *testing.T, s tokenSpec) string {
	t.Helper()
	tok := jwt.NewWithClaims(s.method, s.claims)
	if s.kid != "" {
		tok.Header["kid"] = s.kid
	}
	out, err := tok.SignedString(s.key)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func accessClaimsFor(team string, now time.Time, extra jwt.MapClaims) jwt.MapClaims {
	c := jwt.MapClaims{
		"aud":   []string{testAudience},
		"iss":   team,
		"iat":   now.Unix(),
		"nbf":   now.Unix(),
		"exp":   now.Add(time.Hour).Unix(),
		"email": "ops@acme.org",
		"type":  "app",
	}
	for k, v := range extra {
		if v == nil {
			delete(c, k)
		} else {
			c[k] = v
		}
	}
	return c
}

func newCFAuth(t *testing.T, f *fakeAccess, now *time.Time, opts ...Option) *Authenticator {
	t.Helper()
	all := append([]Option{
		WithHTTPClient(f.server.Client()),
		WithClock(func() time.Time { return *now }),
	}, opts...)
	a, err := New(config.AuthConfig{Mode: config.AuthModeCloudflareAccess, CFTeamDomain: f.team(), CFAudience: testAudience}, all...)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestCloudflareAccess(t *testing.T) {
	keyA, _ := rsaKeys(t)
	ec := ecKey(t)
	f := newFakeAccess(t)
	f.setKeys(map[string]crypto.PublicKey{"rsa-a": &keyA.PublicKey, "ec-1": &ec.PublicKey})
	now := time.Now().Truncate(time.Second)
	a := newCFAuth(t, f, &now)
	team := f.team()

	cases := []struct {
		name      string
		token     string
		viaCookie bool
		wantActor string // "" means rejected
	}{
		{"RS256 header", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, nil)}), false, "ops@acme.org"},
		{"ES256 cookie", sign(t, tokenSpec{jwt.SigningMethodES256, ec, "ec-1", accessClaimsFor(team, now, nil)}), true, "ops@acme.org"},
		{"service token", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"email": nil, "common_name": "fleet.access"})}), false, "fleet.access"},
		{"no identity", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"email": nil})}), false, ""},
		{"expired", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"exp": now.Add(-time.Hour).Unix()})}), false, ""},
		{"missing exp", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"exp": nil})}), false, ""},
		{"not yet valid", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"nbf": now.Add(time.Hour).Unix()})}), false, ""},
		{"wrong audience", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"aud": []string{"other-app"}})}), false, ""},
		{"wrong issuer", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "rsa-a", accessClaimsFor(team, now, jwt.MapClaims{"iss": "https://evil.cloudflareaccess.com"})}), false, ""},
		{"no kid", sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "", accessClaimsFor(team, now, nil)}), false, ""},
		{"kid points at other key", sign(t, tokenSpec{jwt.SigningMethodES256, ec, "rsa-a", accessClaimsFor(team, now, nil)}), false, ""},
		{"HS256 with public key bytes", sign(t, tokenSpec{jwt.SigningMethodHS256, []byte("rsa-a"), "rsa-a", accessClaimsFor(team, now, nil)}), false, ""},
		{"alg none", sign(t, tokenSpec{jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, "rsa-a", accessClaimsFor(team, now, nil)}), false, ""},
		{"garbage", "not.a.jwt", false, ""},
		{"missing", "", false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
			if tc.token != "" {
				if tc.viaCookie {
					req.AddCookie(&http.Cookie{Name: CFAccessCookie, Value: tc.token})
				} else {
					req.Header.Set(CFAccessHeader, tc.token)
				}
			}
			status, actor := serve(a, req)
			if tc.wantActor == "" {
				if status != http.StatusUnauthorized {
					t.Fatalf("status = %d, want 401 (actor %q)", status, actor)
				}
				return
			}
			if status != http.StatusOK || actor != tc.wantActor {
				t.Fatalf("status = %d actor = %q, want 200 %q", status, actor, tc.wantActor)
			}
		})
	}
}

func TestCloudflareAccessKeyRotation(t *testing.T) {
	keyA, keyB := rsaKeys(t)
	f := newFakeAccess(t)
	f.setKeys(map[string]crypto.PublicKey{"a": &keyA.PublicKey})
	now := time.Now().Truncate(time.Second)
	a := newCFAuth(t, f, &now, WithJWKSMinRefresh(30*time.Second))

	request := func(key *rsa.PrivateKey, kid string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/x", nil)
		req.Header.Set(CFAccessHeader, sign(t, tokenSpec{jwt.SigningMethodRS256, key, kid, accessClaimsFor(f.team(), now, nil)}))
		status, _ := serve(a, req)
		return status
	}

	if got := request(keyA, "a"); got != http.StatusOK {
		t.Fatalf("key a = %d", got)
	}
	if got := request(keyA, "a"); got != http.StatusOK || f.fetches.Load() != 1 {
		t.Fatalf("cached key a = %d, fetches = %d", got, f.fetches.Load())
	}

	// Cloudflare rotates to key b. Unknown kids within the refresh window are
	// refused without refetching (forged kids cannot hammer Cloudflare).
	f.setKeys(map[string]crypto.PublicKey{"a": &keyA.PublicKey, "b": &keyB.PublicKey})
	if got := request(keyB, "b"); got != http.StatusUnauthorized || f.fetches.Load() != 1 {
		t.Fatalf("within refresh window: status %d, fetches %d", got, f.fetches.Load())
	}

	now = now.Add(31 * time.Second)
	if got := request(keyB, "b"); got != http.StatusOK || f.fetches.Load() != 2 {
		t.Fatalf("after rotation: status %d, fetches %d", got, f.fetches.Load())
	}

	// Key a is retired; after the cache TTL the next fetch drops it.
	f.setKeys(map[string]crypto.PublicKey{"b": &keyB.PublicKey})
	now = now.Add(jwksTTL + time.Second)
	if got := request(keyA, "a"); got != http.StatusUnauthorized {
		t.Fatalf("retired key a accepted: %d", got)
	}
	if got := request(keyB, "b"); got != http.StatusOK {
		t.Fatalf("key b after TTL refresh = %d", got)
	}
}

func TestCloudflareAccessKeepsCachedKeysWhenJWKSFails(t *testing.T) {
	keyA, _ := rsaKeys(t)
	f := newFakeAccess(t)
	f.setKeys(map[string]crypto.PublicKey{"a": &keyA.PublicKey})
	now := time.Now().Truncate(time.Second)
	a := newCFAuth(t, f, &now)

	req := func() int {
		r := httptest.NewRequest(http.MethodGet, "/api/x", nil)
		r.Header.Set(CFAccessHeader, sign(t, tokenSpec{jwt.SigningMethodRS256, keyA, "a", accessClaimsFor(f.team(), now, nil)}))
		status, _ := serve(a, r)
		return status
	}
	if got := req(); got != http.StatusOK {
		t.Fatalf("first = %d", got)
	}
	f.server.Close()
	now = now.Add(jwksTTL + time.Minute)
	if got := req(); got != http.StatusOK {
		t.Fatalf("cached key refused while JWKS unreachable: %d", got)
	}
}

func TestCloudflareAccessNeedsTeamAndAudience(t *testing.T) {
	if _, err := New(config.AuthConfig{Mode: config.AuthModeCloudflareAccess, CFTeamDomain: "https://x.cloudflareaccess.com"}); err == nil {
		t.Error("missing audience accepted")
	}
}
