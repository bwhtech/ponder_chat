package sentinel

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"time"
)

const publicTimeout = 10 * time.Second

// ErrChallenged is Cloudflare asking a probe to prove that it is a browser.
// People's browsers pass, so it does not mean that the site is down.
var ErrChallenged = errors.New("Cloudflare asked the check to prove it is a browser")

// checkPublic asks for /health the way a visitor does. When that fails, it asks
// Caddy on this server too, to say on which side the cause is.
func (s *Sentinel) checkPublic(ctx context.Context) Result {
	domain := s.cfg.Instance.Domain
	if domain == "" {
		return skipped(CheckPublic, nil)
	}
	publicErr := s.probes.HTTPHealth(ctx, "https://"+domain+"/health", publicTimeout)
	if publicErr == nil {
		return ok(CheckPublic)
	}
	if caddyErr := s.probes.CaddyHealth(ctx, domain, publicTimeout); caddyErr != nil {
		return failing(CheckPublic, "https://%s/health failed: %s. Caddy on this server failed too: %s. sudo journalctl -u caddy -n 50",
			domain, probeCause(publicErr), probeCause(caddyErr))
	}
	if errors.Is(publicErr, ErrChallenged) {
		res := ok(CheckPublic)
		res.Message = fmt.Sprintf("Caddy works on this server, but %s, so the public address is not checked. Let /health through in Cloudflare.", ErrChallenged)
		return res
	}
	return failing(CheckPublic, "https://%s/health failed: %s. Caddy works on this server, so look at DNS, Cloudflare or the network.",
		domain, probeCause(publicErr))
}

// probeCause drops the `Get "https://...":` that net/http puts before the cause.
func probeCause(err error) string {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		if urlErr.Timeout() {
			return "no answer in time"
		}
		return urlErr.Err.Error()
	}
	return err.Error()
}
