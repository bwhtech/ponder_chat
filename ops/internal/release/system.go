package release

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// SystemHelper is everything the release manager does outside its own files:
// privileged service control through the root-owned helper, Node commands in
// a release, and host facts. Tests replace it with a fake.
type SystemHelper interface {
	// RestartApp restarts ponder-chat.service.
	RestartApp(ctx context.Context) error
	// ApplyConfig installs the release's systemd units and Caddyfile.
	ApplyConfig(ctx context.Context, releaseName string) error
	// RunBootstrap runs the release's workflow migrations
	// (`npx --no-install bootstrap`) with Ponder Chat's env.
	RunBootstrap(ctx context.Context, releaseDir string) error
	// RunPyodideSetup builds sandbox/pyodide's node_modules and vendor.
	RunPyodideSetup(ctx context.Context, releaseDir string) error
	// NodeABI returns the VM's Node ABI (process.versions.modules).
	NodeABI(ctx context.Context) (string, error)
	// FreeDiskBytes returns the bytes free to unprivileged users at path.
	FreeDiskBytes(path string) (uint64, error)
	// SelfExit stops ponder-ops cleanly so systemd starts the new binary.
	SelfExit()
}

// DefaultHelperPath is the root-owned helper that sudoers allows.
const DefaultHelperPath = "/usr/local/libexec/ponder-ops-helper"

// ExecSystem is the production SystemHelper.
type ExecSystem struct {
	// HelperPath defaults to DefaultHelperPath.
	HelperPath string
	// SudoPath defaults to "sudo" (tests point it at a fake).
	SudoPath string
	// CommandTimeout bounds each command; default 15 minutes.
	CommandTimeout time.Duration
}

// NewExecSystem returns the production SystemHelper with default paths.
func NewExecSystem() *ExecSystem {
	return &ExecSystem{HelperPath: DefaultHelperPath}
}

// RestartApp implements SystemHelper.
func (s *ExecSystem) RestartApp(ctx context.Context) error {
	_, err := s.helperCmd(ctx, "restart-app")
	return err
}

// ApplyConfig implements SystemHelper.
func (s *ExecSystem) ApplyConfig(ctx context.Context, releaseName string) error {
	if !validReleaseName(releaseName) {
		return fmt.Errorf("invalid release name %q", releaseName)
	}
	_, err := s.helperCmd(ctx, "apply-config", releaseName)
	return err
}

// RunBootstrap implements SystemHelper through
// `ponder-ops-helper run-bootstrap <release-name>`. The helper (root) runs
// bootstrap in <root_dir>/releases/<release-name> as the ponder-chat user with
// /etc/ponder-chat/env, so the ponder-ops user never reads that file: it holds
// BETTER_AUTH_SECRET and PONDER_ENCRYPTION_KEY.
func (s *ExecSystem) RunBootstrap(ctx context.Context, releaseDir string) error {
	name := filepath.Base(filepath.Clean(releaseDir))
	if !validReleaseName(name) {
		return fmt.Errorf("invalid release name %q", name)
	}
	_, err := s.helperCmd(ctx, "run-bootstrap", name)
	return err
}

func validReleaseName(name string) bool {
	return releaseNamePattern.MatchString(name) && name != "." && name != ".."
}

// helperCmd runs `sudo -n <helper> args...`.
func (s *ExecSystem) helperCmd(ctx context.Context, args ...string) (string, error) {
	sudo := s.SudoPath
	if sudo == "" {
		sudo = "sudo"
	}
	return s.run(ctx, "", nil, sudo, append([]string{"-n", s.helper()}, args...)...)
}

// RunPyodideSetup implements SystemHelper.
func (s *ExecSystem) RunPyodideSetup(ctx context.Context, releaseDir string) error {
	_, err := s.run(ctx, releaseDir, nil, filepath.Join(releaseDir, "sandbox", "pyodide", "setup.sh"))
	return err
}

// NodeABI implements SystemHelper.
func (s *ExecSystem) NodeABI(ctx context.Context) (string, error) {
	out, err := s.run(ctx, "", nil, "node", "-p", "process.versions.modules")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(out), nil
}

// FreeDiskBytes implements SystemHelper.
func (s *ExecSystem) FreeDiskBytes(path string) (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, fmt.Errorf("statfs %s: %w", path, err)
	}
	return st.Bavail * uint64(st.Bsize), nil
}

// SelfExit implements SystemHelper. SIGTERM goes through main's signal
// handler, which closes HTTP and SQLite before exiting; systemd
// (Restart=always) then starts the new binary.
func (s *ExecSystem) SelfExit() {
	_ = syscall.Kill(os.Getpid(), syscall.SIGTERM)
}

func (s *ExecSystem) helper() string {
	if s.HelperPath == "" {
		return DefaultHelperPath
	}
	return s.HelperPath
}

// commandOutputTail keeps the end of a failed command's output for the
// deploy step's message.
const commandOutputTail = 2000

func (s *ExecSystem) run(ctx context.Context, dir string, env []string, name string, args ...string) (string, error) {
	timeout := s.CommandTimeout
	if timeout <= 0 {
		timeout = 15 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Env = env
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		text := strings.TrimSpace(out.String())
		if len(text) > commandOutputTail {
			text = "…" + text[len(text)-commandOutputTail:]
		}
		return "", fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, text)
	}
	return out.String(), nil
}
