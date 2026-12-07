package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
)

type pinger interface {
	Ping(ctx context.Context) error
}

type handlerDeps struct {
	auth   *auth.Authenticator
	store  pinger
	devWeb string // Vite dev server URL; empty serves the embedded build
}

// newHandler wires the routes. Every route except /healthz and the login
// routes sits behind the auth middleware.
func newHandler(d handlerDeps) (http.Handler, error) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+auth.HealthPath, func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := d.store.Ping(ctx); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "ops.db unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": version})
	})
	mux.Handle(auth.LoginPath, d.auth.LoginHandler())
	mux.Handle(auth.LogoutPath, d.auth.LogoutHandler())
	mux.Handle("GET /api/me", d.auth.MeHandler())
	// /api misses are always JSON, never the SPA's index.html.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	})

	if d.devWeb != "" {
		target, err := url.Parse(d.devWeb)
		if err != nil || target.Scheme == "" || target.Host == "" {
			return nil, fmt.Errorf("--dev-web must be a URL such as http://127.0.0.1:5173, got %q", d.devWeb)
		}
		mux.Handle("/", httputil.NewSingleHostReverseProxy(target))
	} else {
		mux.Handle("/", spaHandler(webFS()))
	}
	return securityHeaders(d.auth.Middleware(mux)), nil
}

// spaHandler serves the built console. Hashed files under /assets/ are
// cached forever; every other path falls back to index.html (no-cache) so
// client-side routes work. Missing /assets/ files are real 404s.
func spaHandler(files fs.FS) http.Handler {
	fileServer := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if name != "" && name != "index.html" {
			if info, err := fs.Stat(files, name); err == nil && !info.IsDir() {
				if strings.HasPrefix(name, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				fileServer.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(name, "assets/") {
				http.NotFound(w, r)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		index, err := fs.ReadFile(files, "index.html")
		if err != nil {
			http.Error(w, "console not built", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(index)
	})
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
