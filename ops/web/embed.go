// Package web embeds the built ops console (ops/web/dist).
//
// The shadcn/ui Vite app replaces dist/ at build time. A placeholder
// dist/index.html is committed so the Go binary builds without Node.
package web

import (
	"embed"
	"io/fs"
)

// FS holds the built console, rooted at "dist". "all:" keeps files whose
// names start with "_" or "." (Vite chunks).
//
//go:embed all:dist
var FS embed.FS

// Dist returns the built console with "dist/" stripped, so "index.html" is at
// the root.
func Dist() fs.FS {
	sub, err := fs.Sub(FS, "dist")
	if err != nil {
		panic(err) // "dist" is a constant, valid path
	}
	return sub
}
