package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// DefaultTailscaleSocket is where tailscaled serves its LocalAPI.
const DefaultTailscaleSocket = "/var/run/tailscale/tailscaled.sock"

// TailscaleUserLoginHeader is set by Tailscale Serve on proxied requests.
const TailscaleUserLoginHeader = "Tailscale-User-Login"

// taggedDevicesLogin is the LoginName Tailscale reports for tagged nodes,
// which belong to no user.
const taggedDevicesLogin = "tagged-devices"

// WhoIsClient resolves a tailnet peer address ("100.64.0.5:41234") to the
// login name of the user who owns that node.
type WhoIsClient interface {
	WhoIs(ctx context.Context, remoteAddr string) (string, error)
}

type tailscaleVerifier struct {
	whois   WhoIsClient
	allowed map[string]bool // empty: any tailnet user
}

func newTailscaleVerifier(cfg config.AuthConfig, whois WhoIsClient) *tailscaleVerifier {
	allowed := map[string]bool{}
	for _, u := range cfg.TailscaleAllowedUsers {
		if u = strings.ToLower(strings.TrimSpace(u)); u != "" {
			allowed[u] = true
		}
	}
	return &tailscaleVerifier{whois: whois, allowed: allowed}
}

// authenticate trusts the Tailscale-User-Login header only on connections
// from loopback, where Tailscale Serve is the proxy (Serve replaces any copy
// the browser sent). Direct tailnet connections are resolved with WhoIs and
// the header is ignored, so remote peers cannot spoof it.
func (v *tailscaleVerifier) authenticate(r *http.Request) (string, error) {
	var login string
	if isLoopbackPeer(r.RemoteAddr) {
		login = strings.TrimSpace(r.Header.Get(TailscaleUserLoginHeader))
		if login == "" {
			return "", errUnauthenticated
		}
	} else {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		var err error
		if login, err = v.whois.WhoIs(ctx, r.RemoteAddr); err != nil {
			return "", fmt.Errorf("tailscale whois: %w", err)
		}
	}
	login = strings.ToLower(login)
	if login == "" || login == taggedDevicesLogin {
		return "", errors.New("tailscale: peer is not a tailnet user")
	}
	if len(v.allowed) > 0 && !v.allowed[login] {
		return "", fmt.Errorf("tailscale: %s is not in tailscale_allowed_users", login)
	}
	return login, nil
}

func isLoopbackPeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// LocalAPIWhoIs queries tailscaled's LocalAPI over its Unix socket.
type LocalAPIWhoIs struct {
	client *http.Client
}

// NewLocalAPIWhoIs returns a WhoIsClient that talks to tailscaled at
// socketPath.
func NewLocalAPIWhoIs(socketPath string) *LocalAPIWhoIs {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
	return &LocalAPIWhoIs{client: &http.Client{Transport: transport, Timeout: 5 * time.Second}}
}

// WhoIs implements WhoIsClient.
func (c *LocalAPIWhoIs) WhoIs(ctx context.Context, remoteAddr string) (string, error) {
	// tailscaled checks the Host header; "local-tailscaled.sock" is what its
	// own client sends.
	u := "http://local-tailscaled.sock/localapi/v0/whois?addr=" + url.QueryEscape(remoteAddr)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("localapi whois: status %d", resp.StatusCode)
	}
	var body struct {
		UserProfile struct {
			LoginName string `json:"LoginName"`
		} `json:"UserProfile"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return "", fmt.Errorf("localapi whois: %w", err)
	}
	if body.UserProfile.LoginName == "" {
		return "", errors.New("localapi whois: no user for peer")
	}
	return body.UserProfile.LoginName, nil
}
