package api

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"strings"
	"time"
)

// webHandler serves the console: a reverse proxy to a Vite dev server when
// DevWeb is a URL, a built console on disk when DevWeb is a directory, and
// the embedded WebFS otherwise.
func (h *Handler) webHandler() (http.Handler, error) {
	dev := h.d.DevWeb
	switch {
	case dev == "":
		if h.d.WebFS == nil {
			return nil, errors.New("api: WebFS is required when DevWeb is empty")
		}
		return spaHandler(h.d.WebFS), nil
	case strings.HasPrefix(dev, "http://") || strings.HasPrefix(dev, "https://"):
		target, err := url.Parse(dev)
		if err != nil || target.Host == "" {
			return nil, fmt.Errorf("--dev-web must be a URL such as http://127.0.0.1:5173 or a directory, got %q", dev)
		}
		return httputil.NewSingleHostReverseProxy(target), nil
	default:
		info, err := os.Stat(dev)
		if err != nil || !info.IsDir() {
			return nil, fmt.Errorf("--dev-web must be a URL such as http://127.0.0.1:5173 or a directory, got %q", dev)
		}
		return spaHandler(os.DirFS(dev)), nil
	}
}

const immutable = "public, max-age=31536000, immutable"

// spaHandler serves the built console. Hashed files under /assets/ are
// cached forever (and served from a .gz twin when the client takes gzip);
// every other path falls back to index.html (no-cache) so client-side routes
// work. Missing /assets/ files are real 404s.
func spaHandler(files fs.FS) http.Handler {
	fileServer := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		isAsset := strings.HasPrefix(name, "assets/")
		if name != "" && name != "index.html" {
			if info, err := fs.Stat(files, name); err == nil && !info.IsDir() {
				if !isAsset {
					w.Header().Set("Cache-Control", "no-cache")
					fileServer.ServeHTTP(w, r)
					return
				}
				w.Header().Set("Cache-Control", immutable)
				if serveGzip(w, r, files, name, info.ModTime()) {
					return
				}
				fileServer.ServeHTTP(w, r)
				return
			}
			if isAsset {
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

// serveGzip serves name.gz with Content-Encoding: gzip when it exists and
// the client accepts gzip. It reports whether it answered.
func serveGzip(w http.ResponseWriter, r *http.Request, files fs.FS, name string, modTime time.Time) bool {
	gz := name + ".gz"
	if info, err := fs.Stat(files, gz); err != nil || info.IsDir() {
		return false
	}
	w.Header().Add("Vary", "Accept-Encoding")
	if !acceptsGzip(r.Header.Get("Accept-Encoding")) {
		return false
	}
	data, err := fs.ReadFile(files, gz)
	if err != nil {
		return false
	}
	ctype := mime.TypeByExtension(path.Ext(name))
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Encoding", "gzip")
	http.ServeContent(w, r, name, modTime, bytes.NewReader(data))
	return true
}

// acceptsGzip reads an Accept-Encoding header: gzip (or *) without q=0.
func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		coding, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		coding = strings.ToLower(strings.TrimSpace(coding))
		if coding != "gzip" && coding != "*" {
			continue
		}
		q := strings.ReplaceAll(strings.ToLower(params), " ", "")
		if q == "q=0" || q == "q=0.0" || q == "q=0.00" || q == "q=0.000" {
			return false
		}
		return true
	}
	return false
}
