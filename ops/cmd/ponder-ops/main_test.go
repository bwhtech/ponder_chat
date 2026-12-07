package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

const apiToken = "pops_main-test"

func TestRunVersionAndSubcommands(t *testing.T) {
	var out, errOut bytes.Buffer
	want := "ponder-ops " + version + " (commit " + commit + ", built " + builtAt + ")"
	if code := run(context.Background(), []string{"--version"}, nil, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != want {
		t.Errorf("--version = %d %q", code, out.String())
	}

	out.Reset()
	if code := run(context.Background(), []string{"hash-password"}, strings.NewReader("s3cret pass\n"), &out, &errOut); code != 0 {
		t.Fatalf("hash-password = %d %s", code, errOut.String())
	}
	if ok, err := config.VerifyPassword("s3cret pass", strings.TrimSpace(out.String())); err != nil || !ok {
		t.Errorf("hash-password output does not verify: %q", out.String())
	}
	if code := run(context.Background(), []string{"hash-password"}, strings.NewReader("\n"), &out, &errOut); code == 0 {
		t.Error("empty password hashed")
	}

	out.Reset()
	if code := run(context.Background(), []string{"hash-token"}, nil, &out, &errOut); code != 0 {
		t.Fatalf("hash-token = %d", code)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	token := strings.TrimSpace(strings.TrimPrefix(lines[0], "token:"))
	hash := strings.TrimSpace(strings.TrimPrefix(lines[1], "sha256:"))
	if !strings.HasPrefix(token, "pops_") || hash != config.HashAPIToken(token) {
		t.Errorf("hash-token output = %q", out.String())
	}

	out.Reset()
	if code := run(context.Background(), []string{"hash-token", "--stdin"}, strings.NewReader("abc\n"), &out, &errOut); code != 0 ||
		strings.TrimSpace(out.String()) != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Errorf("hash-token --stdin = %d %q", code, out.String())
	}
}

func TestRunRefusesInvalidConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("[instance]\nid = \"acme\"\n[server]\nlisten = \"0.0.0.0:3501\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"--config", path}, nil, &out, &errOut); code != 1 {
		t.Fatalf("exit = %d", code)
	}
	for _, want := range []string{"auth.mode is required", "not a loopback address"} {
		if !strings.Contains(errOut.String(), want) {
			t.Errorf("stderr missing %q:\n%s", want, errOut.String())
		}
	}
}

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	return addr
}

func writeConfig(t *testing.T, dir string) string {
	t.Helper()
	cfg := "[instance]\nid = \"acme\"\n[server]\ndata_dir = \"" + filepath.Join(dir, "data") + "\"\n" +
		"[auth]\nmode = \"token\"\napi_token_hashes = [\"" + config.HashAPIToken(apiToken) + "\"]\n" +
		"[ponder]\nroot_dir = \"" + filepath.Join(dir, "srv") + "\"\ninternal_url = \"http://127.0.0.1:1\"\ninternal_secret = \"s\"\n" +
		"[backup]\nlocal_dir = \"" + filepath.Join(dir, "backups") + "\"\n"
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func authedGet(t *testing.T, url string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, url, nil)
	req.Header.Set("Authorization", "Bearer "+apiToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp, string(body)
}

func TestRunServesTheWiredAPIAndShutsDownOnSignal(t *testing.T) {
	dir := t.TempDir()
	addr := freeAddr(t)
	path := writeConfig(t, dir)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	var errOut bytes.Buffer
	var mu sync.Mutex
	go func() {
		code := run(ctx, []string{"--config", path, "--listen", addr}, nil, &bytes.Buffer{}, &lockedWriter{mu: &mu, w: &errOut})
		done <- code
	}()

	var (
		resp *http.Response
		err  error
	)
	for i := 0; i < 100; i++ {
		resp, err = http.Get("http://" + addr + "/healthz")
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		cancel()
		t.Fatalf("server never came up: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("healthz = %d", resp.StatusCode)
	}
	for _, f := range []string{"ops.db", "session.key"} {
		if _, err := os.Stat(filepath.Join(dir, "data", f)); err != nil {
			t.Errorf("%s not created: %v", f, err)
		}
	}

	base := "http://" + addr
	for path, want := range map[string]string{
		"/api/me":                       `"authMode":"token"`,
		"/api/instance":                 `"drChecklist"`,
		"/api/backups":                  `"localDumps":[]`,
		"/api/deploys":                  `"deploys":[]`,
		"/api/sentinel/events":          `"events":[]`,
		"/api/does-not-exist":           `"error":"not found"`,
		"/api/deploys/nope/stream":      `"error":"no such deploy"`,
		"/api/logs/stream?unit=sshd":    `unit not allowed`,
		"/api/backups/local/..%2Fx.txt": `not a dump file name`,
		"/":                             "ponder-ops",
	} {
		resp, body := authedGet(t, base+path)
		if !strings.Contains(body, want) {
			t.Errorf("GET %s = %d %q, want %q", path, resp.StatusCode, body, want)
		}
	}

	cancel()
	select {
	case code := <-done:
		mu.Lock()
		defer mu.Unlock()
		if code != 0 {
			t.Errorf("exit = %d\n%s", code, errOut.String())
		}
		if !strings.Contains(errOut.String(), "waiting for running deploys") {
			t.Errorf("no graceful shutdown in log:\n%s", errOut.String())
		}
	case <-time.After(15 * time.Second):
		t.Fatal("server did not shut down")
	}
}

func TestRunRefusesBadDevWeb(t *testing.T) {
	dir := t.TempDir()
	path := writeConfig(t, dir)
	var errOut bytes.Buffer
	code := run(context.Background(), []string{"--config", path, "--listen", freeAddr(t), "--dev-web", filepath.Join(dir, "missing")}, nil, &bytes.Buffer{}, &errOut)
	if code != 1 || !strings.Contains(errOut.String(), "--dev-web") {
		t.Errorf("exit = %d\n%s", code, errOut.String())
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	w  io.Writer
}

func (l *lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}
