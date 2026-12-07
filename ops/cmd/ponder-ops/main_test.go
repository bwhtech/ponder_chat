package main

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

type fakePinger struct{ err error }

func (p fakePinger) Ping(context.Context) error { return p.err }

const apiToken = "pops_main-test"

func testHandler(t *testing.T, files fs.FS, ping error) http.Handler {
	t.Helper()
	prev := webFS
	webFS = func() fs.FS { return files }
	t.Cleanup(func() { webFS = prev })

	a, err := auth.New(config.AuthConfig{Mode: config.AuthModeToken, APITokenHashes: []string{config.HashAPIToken(apiToken)}})
	if err != nil {
		t.Fatal(err)
	}
	h, err := newHandler(handlerDeps{auth: a, store: fakePinger{ping}})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func get(h http.Handler, path string, authed bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if authed {
		req.Header.Set("Authorization", "Bearer "+apiToken)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

var consoleFiles = fstest.MapFS{
	"index.html":           {Data: []byte("<!doctype html><title>console</title>")},
	"assets/index-abc.js":  {Data: []byte("console.log(1)")},
	"favicon.svg":          {Data: []byte("<svg/>")},
	"assets/_chunk-def.js": {Data: []byte("x")},
}

func TestHandlerHealthzIsPublic(t *testing.T) {
	h := testHandler(t, consoleFiles, nil)
	rec := get(h, "/healthz", false)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("healthz = %d %s", rec.Code, rec.Body)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Error("security headers missing")
	}

	h = testHandler(t, consoleFiles, errors.New("disk I/O error"))
	if rec := get(h, "/healthz", false); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("healthz with broken db = %d", rec.Code)
	}
}

func TestHandlerRequiresAuth(t *testing.T) {
	h := testHandler(t, consoleFiles, nil)
	for _, path := range []string{"/", "/api/me", "/api/overview", "/assets/index-abc.js"} {
		if rec := get(h, path, false); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s unauthenticated = %d", path, rec.Code)
		}
	}
	if rec := get(h, "/api/me", true); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"authMode":"token"`) {
		t.Errorf("/api/me = %d %s", rec.Code, rec.Body)
	}
}

func TestHandlerAPIMissIsJSON404(t *testing.T) {
	h := testHandler(t, consoleFiles, nil)
	rec := get(h, "/api/nope", true)
	if rec.Code != http.StatusNotFound || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Errorf("/api/nope = %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
}

func TestHandlerServesSPA(t *testing.T) {
	h := testHandler(t, consoleFiles, nil)

	for _, path := range []string{"/", "/backups", "/releases/v1.2.0"} {
		rec := get(h, path, true)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>console</title>") || rec.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s = %d %q %q", path, rec.Code, rec.Header().Get("Cache-Control"), rec.Body)
		}
	}
	for _, path := range []string{"/assets/index-abc.js", "/assets/_chunk-def.js"} {
		rec := get(h, path, true)
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Errorf("%s = %d %q", path, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}
	if rec := get(h, "/favicon.svg", true); rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("favicon = %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if rec := get(h, "/assets/missing.js", true); rec.Code != http.StatusNotFound {
		t.Errorf("missing asset = %d", rec.Code)
	}
}

func TestEmbeddedPlaceholderIsServed(t *testing.T) {
	h := testHandler(t, webFS(), nil)
	if rec := get(h, "/", true); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "ponder-ops") {
		t.Errorf("embedded index = %d %s", rec.Code, rec.Body)
	}
}

func TestHandlerRejectsBadDevWebURL(t *testing.T) {
	a, _ := auth.New(config.AuthConfig{Mode: config.AuthModeToken, APITokenHashes: []string{config.HashAPIToken(apiToken)}})
	if _, err := newHandler(handlerDeps{auth: a, store: fakePinger{}, devWeb: "not a url"}); err == nil {
		t.Error("bad --dev-web accepted")
	}
}

func TestRunVersionAndSubcommands(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"--version"}, nil, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != version {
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

func TestRunServesAndShutsDownOnSignal(t *testing.T) {
	dir := t.TempDir()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()

	cfg := "[instance]\nid = \"acme\"\n[server]\ndata_dir = \"" + filepath.Join(dir, "data") + "\"\n" +
		"[auth]\nmode = \"token\"\napi_token_hashes = [\"" + config.HashAPIToken(apiToken) + "\"]\n"
	path := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(path, []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	var errOut bytes.Buffer
	go func() { done <- run(ctx, []string{"--config", path, "--listen", addr}, nil, &bytes.Buffer{}, &errOut) }()

	var resp *http.Response
	for i := 0; i < 100; i++ {
		resp, err = http.Get("http://" + addr + "/healthz")
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		cancel()
		t.Fatalf("server never came up: %v\n%s", err, errOut.String())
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

	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit = %d\n%s", code, errOut.String())
		}
	case <-time.After(15 * time.Second):
		t.Fatal("server did not shut down")
	}
}
