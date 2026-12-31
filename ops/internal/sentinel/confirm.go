package sentinel

import (
	"context"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// confirmAttempts is how often a new failure is checked again before it alerts.
const confirmAttempts = 2

// needsConfirming reports whether a failure may be a restart or a network blip:
// a new failure of a service or a /health check.
func (s *Sentinel) needsConfirming(ctx context.Context, res Result) bool {
	if res.Status != store.CheckFailing {
		return false
	}
	if res.Key != CheckHealth && res.Key != CheckPublic && !strings.HasPrefix(res.Key, "service-") {
		return false
	}
	prev, err := s.store.GetSentinelCheck(ctx, res.Key)
	return err != nil || prev.Status != store.CheckFailing
}

// confirm checks the new failures again, confirmDelay apart, and writes each
// one's last result to results. unconfirmed maps a check to its place there.
func (s *Sentinel) confirm(ctx context.Context, unconfirmed map[int]check, results []Result) error {
	for range confirmAttempts {
		if len(unconfirmed) == 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(s.confirmDelay):
		}
		for i, c := range unconfirmed {
			results[i] = c.run(ctx)
			if results[i].Status != store.CheckFailing {
				s.log.Info("sentinel: a short failure passed", "check", c.key)
				delete(unconfirmed, i)
			}
		}
	}
	return ctx.Err()
}
