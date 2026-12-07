package release

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// PonderStatus is what Ponder Chat's GET /_internal/status answers
// (server/internal-control.ts, Status).
type PonderStatus struct {
	// ActiveRuns is nil when Ponder Chat could not count its runs (the
	// database did not answer): an unknown count, never 0.
	ActiveRuns      *int    `json:"activeRuns"`
	Draining        bool    `json:"draining"`
	Version         string  `json:"version"`
	UptimeSeconds   float64 `json:"uptimeSeconds"`
	DBOk            bool    `json:"dbOk"`
	WorkerLockHeld  bool    `json:"workerLockHeld"`
	PythonReady     bool    `json:"pythonReady"`
	WebBuildPresent bool    `json:"webBuildPresent"`
	S3Enabled       bool    `json:"s3Enabled"`
}

// Healthy reports whether the process is ready to serve: the database
// answers, the web build is there and it holds the workflow worker's lock.
func (s PonderStatus) Healthy() bool {
	return s.DBOk && s.WebBuildPresent && s.WorkerLockHeld
}

// PonderClient talks to Ponder Chat's loopback-only /_internal/* routes.
type PonderClient interface {
	Status(ctx context.Context) (PonderStatus, error)
	// SetDrain turns drain mode on or off: while on, new chat messages get 503
	// and running replies finish.
	SetDrain(ctx context.Context, draining bool) error
}

// HTTPPonder is the PonderClient over HTTP.
type HTTPPonder struct {
	// BaseURL is ponder.internal_url, e.g. http://127.0.0.1:3500.
	BaseURL string
	// Secret is sent as "Authorization: Bearer <secret>".
	Secret string
	HTTP   *http.Client
}

// NewPonderClient returns a client for baseURL with the shared internal secret.
func NewPonderClient(baseURL, secret string) *HTTPPonder {
	return &HTTPPonder{BaseURL: baseURL, Secret: secret, HTTP: &http.Client{Timeout: 5 * time.Second}}
}

// Status implements PonderClient.
func (p *HTTPPonder) Status(ctx context.Context) (PonderStatus, error) {
	var status PonderStatus
	err := p.call(ctx, http.MethodGet, "/_internal/status", nil, &status)
	return status, err
}

// SetDrain implements PonderClient.
func (p *HTTPPonder) SetDrain(ctx context.Context, draining bool) error {
	body, err := json.Marshal(map[string]bool{"draining": draining})
	if err != nil {
		return err
	}
	return p.call(ctx, http.MethodPost, "/_internal/drain", body, nil)
}

func (p *HTTPPonder) call(ctx context.Context, method, path string, body []byte, out any) error {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(p.BaseURL, "/")+path, reader)
	if err != nil {
		return fmt.Errorf("ponder: %w", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+p.Secret)
	client := p.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("ponder: %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("ponder: %s %s: HTTP %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(detail)))
	}
	if out == nil {
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
		return fmt.Errorf("ponder: decode %s: %w", path, err)
	}
	return nil
}
