package auth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// Cloudflare Access request header and cookie carrying the signed JWT.
const (
	CFAccessHeader = "Cf-Access-Jwt-Assertion"
	CFAccessCookie = "CF_Authorization"
)

// jwksTTL is how long fetched keys are trusted before a routine refetch.
const jwksTTL = time.Hour

type accessClaims struct {
	jwt.RegisteredClaims
	Email string `json:"email"`
	// CommonName is set for Service Token logins instead of Email.
	CommonName string `json:"common_name"`
}

type cloudflareVerifier struct {
	issuer   string
	audience string
	jwks     *jwksCache
	parser   *jwt.Parser
}

func newCloudflareVerifier(cfg config.AuthConfig, o options) *cloudflareVerifier {
	team := config.NormalizeTeamDomain(cfg.CFTeamDomain)
	return &cloudflareVerifier{
		issuer:   team,
		audience: cfg.CFAudience,
		jwks: &jwksCache{
			url:        team + "/cdn-cgi/access/certs",
			client:     o.httpClient,
			now:        o.now,
			minRefresh: o.jwksRefresh,
		},
		parser: jwt.NewParser(
			jwt.WithValidMethods([]string{"RS256", "ES256"}),
			jwt.WithAudience(cfg.CFAudience),
			jwt.WithIssuer(team),
			jwt.WithExpirationRequired(),
			jwt.WithTimeFunc(o.now),
			jwt.WithLeeway(30*time.Second),
		),
	}
}

func (v *cloudflareVerifier) authenticate(r *http.Request) (string, error) {
	raw := r.Header.Get(CFAccessHeader)
	if raw == "" {
		if c, err := r.Cookie(CFAccessCookie); err == nil {
			raw = c.Value
		}
	}
	if raw == "" {
		return "", errUnauthenticated
	}
	claims := &accessClaims{}
	_, err := v.parser.ParseWithClaims(raw, claims, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if kid == "" {
			return nil, errors.New("token has no kid")
		}
		return v.jwks.key(r.Context(), kid)
	})
	if err != nil {
		return "", fmt.Errorf("cloudflare access: %w", err)
	}
	if claims.Email != "" {
		return claims.Email, nil
	}
	if claims.CommonName != "" {
		return claims.CommonName, nil
	}
	return "", errors.New("cloudflare access: token has neither email nor common_name")
}

// jwksCache holds the team's signing keys. It refetches after jwksTTL, and
// early when a token names an unknown key ID (key rotation), at most once
// per minRefresh so forged kids cannot hammer Cloudflare.
type jwksCache struct {
	url        string
	client     *http.Client
	now        func() time.Time
	minRefresh time.Duration

	mu        sync.Mutex
	keys      map[string]any
	fetchedAt time.Time
}

func (c *jwksCache) key(ctx context.Context, kid string) (any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := c.now()
	key, known := c.keys[kid]
	stale := c.keys == nil || now.Sub(c.fetchedAt) > jwksTTL
	mayRefresh := c.keys == nil || now.Sub(c.fetchedAt) >= c.minRefresh
	if (stale || !known) && mayRefresh {
		keys, err := c.fetch(ctx)
		if err != nil {
			if known {
				return key, nil // keep serving the cached key while Cloudflare is unreachable
			}
			return nil, err
		}
		c.keys, c.fetchedAt = keys, now
		key, known = keys[kid]
	}
	if !known {
		return nil, fmt.Errorf("unknown signing key %q", kid)
	}
	return key, nil
}

type jwk struct {
	Kid string `json:"kid"`
	Kty string `json:"kty"`
	Alg string `json:"alg"`
	Use string `json:"use"`
	N   string `json:"n"`
	E   string `json:"e"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

func (c *jwksCache) fetch(ctx context.Context) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch jwks: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch jwks: status %d", resp.StatusCode)
	}
	var body struct {
		Keys []jwk `json:"keys"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return nil, fmt.Errorf("decode jwks: %w", err)
	}
	keys := make(map[string]any, len(body.Keys))
	for _, k := range body.Keys {
		if k.Kid == "" || (k.Use != "" && k.Use != "sig") {
			continue
		}
		pub, err := k.publicKey()
		if err != nil {
			continue // skip keys we cannot use; others may still verify
		}
		keys[k.Kid] = pub
	}
	if len(keys) == 0 {
		return nil, errors.New("jwks has no usable signing keys")
	}
	return keys, nil
}

func (k jwk) publicKey() (any, error) {
	switch k.Kty {
	case "RSA":
		n, err := decodeB64(k.N)
		if err != nil {
			return nil, err
		}
		e, err := decodeB64(k.E)
		if err != nil || len(e) == 0 || len(e) > 4 {
			return nil, errors.New("bad RSA exponent")
		}
		pub := &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
		if pub.N.BitLen() < 2048 || pub.E < 3 {
			return nil, errors.New("weak RSA key")
		}
		return pub, nil
	case "EC":
		if k.Crv != "P-256" {
			return nil, fmt.Errorf("unsupported curve %q", k.Crv)
		}
		x, err := decodeB64(k.X)
		if err != nil {
			return nil, err
		}
		y, err := decodeB64(k.Y)
		if err != nil {
			return nil, err
		}
		if len(x) > 32 || len(y) > 32 {
			return nil, errors.New("bad EC point")
		}
		point := make([]byte, 65)
		point[0] = 4
		copy(point[33-len(x):33], x)
		copy(point[65-len(y):], y)
		pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), point)
		if err != nil {
			return nil, fmt.Errorf("bad EC point: %w", err)
		}
		return pub, nil
	default:
		return nil, fmt.Errorf("unsupported key type %q", k.Kty)
	}
}

func decodeB64(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(s)
}
