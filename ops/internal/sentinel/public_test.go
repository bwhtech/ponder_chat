package sentinel

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

const publicURL = "https://chat.acme.org/health"

func TestPublicCheckSaysWhereTheCauseIs(t *testing.T) {
	h := newHarness(t)
	h.probes.healthFail[publicURL] = true
	msg := failMessage(t, h.run(t), CheckPublic)
	if !strings.Contains(msg, "connection refused") || !strings.Contains(msg, "Caddy works on this server") {
		t.Errorf("cause outside the server: %q", msg)
	}

	h.probes.caddyErr = errors.New("certificate has expired")
	msg = failMessage(t, h.run(t), CheckPublic)
	if !strings.Contains(msg, "Caddy on this server failed too: certificate has expired") {
		t.Errorf("cause in Caddy: %q", msg)
	}
}

func TestCloudflareChallengeIsNotAnOutage(t *testing.T) {
	h := newHarness(t)
	h.probes.healthFail[publicURL] = true
	h.run(t)
	h.notify.take()

	h.probes.healthErr = ErrChallenged
	r := h.run(t)[CheckPublic]
	if r.Status != store.CheckOK || !strings.Contains(r.Message, "Let /health through in Cloudflare") {
		t.Errorf("challenged with Caddy up = %+v", r)
	}
	if got := h.notify.take(); len(got) != 1 || got[0].priority != PriorityLow {
		t.Errorf("sent %+v, want one resolution", got)
	}

	h.probes.caddyErr = errors.New("connection refused")
	failMessage(t, h.run(t), CheckPublic)
	if got := h.notify.take(); len(got) != 1 || got[0].priority != PriorityHigh {
		t.Errorf("sent %+v, want an alert when Caddy is down behind the challenge", got)
	}
}

func TestShortFailureDoesNotAlert(t *testing.T) {
	h := newHarness(t)
	h.probes.healthFail[publicURL] = true
	h.probes.healthFails = confirmAttempts
	if r := h.run(t)[CheckPublic]; r.Status != store.CheckOK {
		t.Errorf("public = %+v, want ok", r)
	}
	if got := h.notify.take(); len(got) != 0 {
		t.Errorf("a blip alerted: %+v", got)
	}

	h.probes.healthFail[publicURL] = true
	h.probes.healthFails = confirmAttempts + 1
	h.run(t)
	if got := h.notify.take(); len(got) != 1 || got[0].priority != PriorityHigh {
		t.Errorf("sent %+v, want one alert for a lasting failure", got)
	}
}

func TestSystemProbesChallenge(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cf-Mitigated", "challenge")
		w.WriteHeader(http.StatusForbidden)
	}))
	defer srv.Close()
	err := (&SystemProbes{}).HTTPHealth(context.Background(), srv.URL, time.Second)
	if !errors.Is(err, ErrChallenged) {
		t.Errorf("err = %v, want ErrChallenged", err)
	}
}

func TestSystemProbesCaddyHealthAsksThisServerForTheDomain(t *testing.T) {
	srv := httptest.NewTLSServer(http.NotFoundHandler())
	defer srv.Close()

	p := &SystemProbes{CaddyAddr: srv.Listener.Addr().String()}
	// The test server's certificate is not trusted: the probe reached it and refused.
	err := p.CaddyHealth(context.Background(), "chat.acme.org", time.Second)
	if err == nil || !strings.Contains(probeCause(err), "certificate") {
		t.Errorf("err = %v, want a certificate error", err)
	}
}
