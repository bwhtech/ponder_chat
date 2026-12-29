package sentinel

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
)

// Probes read the machine and the app. Tests replace them; SystemProbes is
// the real thing.
type Probes interface {
	// ServiceActive reports whether systemctl is-active says "active".
	ServiceActive(ctx context.Context, unit string) bool
	// HTTPHealth GETs url and returns an error unless it answers 2xx.
	// Cloudflare's browser challenge is ErrChallenged.
	HTTPHealth(ctx context.Context, url string, timeout time.Duration) error
	// CaddyHealth GETs https://domain/health from Caddy on this server, without
	// DNS or Cloudflare. The certificate must be valid for domain.
	CaddyHealth(ctx context.Context, domain string, timeout time.Duration) error
	PonderStatus(ctx context.Context) (sysinfo.PonderStatus, error)
	Disk() (sysinfo.DiskUsage, error)
	Memory() (sysinfo.Memory, error)
	// DegradedReplies counts "reply degraded:" lines ponder-chat logged
	// in the last window.
	DegradedReplies(ctx context.Context, window time.Duration) (int, error)
	// GitHubToken asks GitHub whether github.token can read github.repo.
	GitHubToken(ctx context.Context) (GitHubTokenResult, error)
}

// GitHubTokenResult is GitHub's answer to the token probe.
type GitHubTokenResult struct {
	StatusCode int
	// RateLimited is a 403/429 caused by the rate limit, not by the token.
	RateLimited bool
}

// SystemProbes are the probes that read the real machine.
type SystemProbes struct {
	Config    *config.Config
	Collector *sysinfo.Collector
	// Run runs journalctl. Default: sysinfo.ExecRunner.
	Run sysinfo.CommandRunner
	// HTTPClient is used for /health and GitHub. Default: http.DefaultClient
	// with per-call timeouts.
	HTTPClient *http.Client
	// CaddyAddr is where Caddy serves HTTPS. Default: 127.0.0.1:443.
	CaddyAddr string
	// GitHubAPI is the API root. Default: https://api.github.com.
	GitHubAPI string
}

func (p *SystemProbes) run() sysinfo.CommandRunner {
	if p.Run != nil {
		return p.Run
	}
	return sysinfo.ExecRunner
}

func (p *SystemProbes) client() *http.Client {
	if p.HTTPClient != nil {
		return p.HTTPClient
	}
	return http.DefaultClient
}

func (p *SystemProbes) ServiceActive(ctx context.Context, unit string) bool {
	return p.Collector.ServiceState(ctx, unit).Active
}

func (p *SystemProbes) HTTPHealth(ctx context.Context, url string, timeout time.Duration) error {
	return getHealth(ctx, p.client(), url, timeout)
}

func (p *SystemProbes) CaddyHealth(ctx context.Context, domain string, timeout time.Duration) error {
	addr := p.CaddyAddr
	if addr == "" {
		addr = "127.0.0.1:443"
	}
	client := http.Client{Transport: &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, addr)
		},
	}}
	return getHealth(ctx, &client, "https://"+domain+"/health", timeout)
}

func getHealth(ctx context.Context, client *http.Client, url string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	if resp.Header.Get("Cf-Mitigated") == "challenge" {
		return ErrChallenged
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func (p *SystemProbes) PonderStatus(ctx context.Context) (sysinfo.PonderStatus, error) {
	return p.Collector.FetchPonderStatus(ctx)
}

func (p *SystemProbes) Disk() (sysinfo.DiskUsage, error) { return p.Collector.Disk() }

func (p *SystemProbes) Memory() (sysinfo.Memory, error) { return p.Collector.Memory() }

// DegradedMarker is what server/workflow/context-step.ts logs for a reply
// written without memory, connectors, skills or trusted pages.
const DegradedMarker = "reply degraded:"

func (p *SystemProbes) DegradedReplies(ctx context.Context, window time.Duration) (int, error) {
	since := fmt.Sprintf("-%dmin", int(window.Minutes()))
	out, err := p.run()(ctx, "journalctl", "-u", "ponder-chat", "--since", since, "--no-pager", "-q", "-o", "cat")
	if err != nil {
		return 0, fmt.Errorf("journalctl: %w", err)
	}
	return CountDegraded(out), nil
}

// CountDegraded counts the lines holding DegradedMarker, like grep -c.
func CountDegraded(journal []byte) int {
	n := 0
	scanner := bufio.NewScanner(bytes.NewReader(journal))
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	for scanner.Scan() {
		if strings.Contains(scanner.Text(), DegradedMarker) {
			n++
		}
	}
	return n
}

func (p *SystemProbes) GitHubToken(ctx context.Context) (GitHubTokenResult, error) {
	api := p.GitHubAPI
	if api == "" {
		api = "https://api.github.com"
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(api, "/")+"/repos/"+p.Config.GitHub.Repo, nil)
	if err != nil {
		return GitHubTokenResult{}, err
	}
	req.Header.Set("Authorization", "Bearer "+p.Config.GitHub.Token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	resp, err := p.client().Do(req)
	if err != nil {
		return GitHubTokenResult{}, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	limited := resp.StatusCode == http.StatusTooManyRequests ||
		(resp.StatusCode == http.StatusForbidden && (resp.Header.Get("X-RateLimit-Remaining") == "0" || resp.Header.Get("Retry-After") != ""))
	return GitHubTokenResult{StatusCode: resp.StatusCode, RateLimited: limited}, nil
}
