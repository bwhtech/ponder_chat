// Package sysinfo collects what ponder-ops shows about the machine and the app:
// Ponder Chat's /_internal/status, systemd unit states, disk, memory, load,
// uptime and read-only Postgres numbers. It builds GET /api/overview.
package sysinfo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// DefaultServices are the units GET /api/overview reports on.
var DefaultServices = []string{"ponder-chat", "postgresql", "caddy", "jaeger"}

// CommandRunner runs a program and returns its standard output. A non-zero
// exit returns the output so far along with the error.
type CommandRunner func(ctx context.Context, name string, args ...string) ([]byte, error)

// ExecRunner is the CommandRunner that runs real programs.
func ExecRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).Output()
}

// Collector gathers host and app state. The zero value of every field except
// Config has a working default; tests replace them.
type Collector struct {
	Config *config.Config
	// HTTPClient calls Ponder Chat. Default: a client with a 5s timeout.
	HTTPClient *http.Client
	// Run runs systemctl. Default: ExecRunner.
	Run CommandRunner
	// ProcRoot is where meminfo, loadavg and uptime are read. Default: /proc.
	ProcRoot string
	// DiskPath is the file system to measure. Default: /.
	DiskPath string
	// StatFS measures a file system. Default: syscall.Statfs.
	StatFS func(path string) (DiskUsage, error)
	// DB is the read-only Postgres connection, nil when ponder.db_dsn is empty.
	DB DB
	// Services are the units to report. Default: DefaultServices.
	Services []string
}

// PonderStatus is Ponder Chat's GET /_internal/status, plus whether it answered.
type PonderStatus struct {
	Reachable bool `json:"reachable"`
	// ActiveRuns is nil when Ponder Chat could not count its runs, or did not answer.
	ActiveRuns      *int    `json:"activeRuns"`
	Draining        bool    `json:"draining"`
	Version         string  `json:"version"`
	UptimeSeconds   float64 `json:"uptimeSeconds"`
	DBOk            bool    `json:"dbOk"`
	WorkerLockHeld  bool    `json:"workerLockHeld"`
	PythonReady     bool    `json:"pythonReady"`
	WebBuildPresent bool    `json:"webBuildPresent"`
	S3Enabled       bool    `json:"s3Enabled"`
	// Error says why Reachable is false.
	Error string `json:"error,omitempty"`
}

// Healthy is what a deploy and the sentinel need: the database answers, the
// web build is there and this process runs the workflow worker.
func (p PonderStatus) Healthy() bool {
	return p.Reachable && p.DBOk && p.WebBuildPresent && p.WorkerLockHeld
}

// Problems lists, in words, why Healthy is false.
func (p PonderStatus) Problems() []string {
	if !p.Reachable {
		return []string{"it does not answer /_internal/status"}
	}
	var problems []string
	if !p.DBOk {
		problems = append(problems, "the database does not answer")
	}
	if !p.WebBuildPresent {
		problems = append(problems, "the web build is missing")
	}
	if !p.WorkerLockHeld {
		problems = append(problems, "it does not hold the workflow worker lock")
	}
	return problems
}

func (c *Collector) httpClient() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{Timeout: 5 * time.Second}
}

// FetchPonderStatus calls GET <ponder.internal_url>/_internal/status with the
// internal secret. When Ponder Chat does not answer, or answers with an error,
// it returns Reachable false and the error.
func (c *Collector) FetchPonderStatus(ctx context.Context) (PonderStatus, error) {
	status, err := c.fetchPonderStatus(ctx)
	if err != nil {
		return PonderStatus{Error: err.Error()}, err
	}
	status.Reachable = true
	return status, nil
}

func (c *Collector) fetchPonderStatus(ctx context.Context) (PonderStatus, error) {
	var status PonderStatus
	secret, err := c.Config.ReadInternalSecret()
	if err != nil {
		return status, err
	}
	url := strings.TrimRight(c.Config.Ponder.InternalURL, "/") + "/_internal/status"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return status, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return status, fmt.Errorf("ponder status: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return status, fmt.Errorf("ponder status: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return status, fmt.Errorf("ponder status: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	if err := json.Unmarshal(body, &status); err != nil {
		return status, fmt.Errorf("ponder status: %w", err)
	}
	status.Error = ""
	return status, nil
}

// ServiceState is one entry of "services" in GET /api/overview.
type ServiceState struct {
	Name string `json:"name"`
	// State is what systemctl is-active prints: active, inactive, failed,
	// activating... or "unknown" when it printed nothing.
	State  string `json:"state"`
	Active bool   `json:"active"`
}

// ServiceState asks systemctl for one unit's active state.
func (c *Collector) ServiceState(ctx context.Context, unit string) ServiceState {
	run := c.Run
	if run == nil {
		run = ExecRunner
	}
	// is-active exits non-zero for every state but "active" and still prints it.
	out, _ := run(ctx, "systemctl", "is-active", unit)
	state := strings.TrimSpace(string(out))
	if i := strings.IndexByte(state, '\n'); i >= 0 {
		state = state[:i]
	}
	if state == "" {
		state = "unknown"
	}
	return ServiceState{Name: unit, State: state, Active: state == "active"}
}

// ServiceStates reports every unit in Services.
func (c *Collector) ServiceStates(ctx context.Context) []ServiceState {
	units := c.Services
	if units == nil {
		units = DefaultServices
	}
	states := make([]ServiceState, 0, len(units))
	for _, unit := range units {
		states = append(states, c.ServiceState(ctx, unit))
	}
	return states
}

// ErrNoDB is returned when ponder.db_dsn is empty.
var ErrNoDB = errors.New("sysinfo: no database configured (ponder.db_dsn)")
