package release

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/klauspost/compress/zstd"
)

func makeTarZst(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw, err := zstd.NewWriter(&buf)
	if err != nil {
		t.Fatal(err)
	}
	tw := tar.NewWriter(zw)
	for _, e := range entries {
		typ := e.typ
		if typ == 0 {
			typ = tar.TypeReg
		}
		mode := e.mode
		if mode == 0 {
			mode = 0o644
			if typ == tar.TypeDir {
				mode = 0o755
			}
		}
		mtime := e.mtime
		if mtime.IsZero() {
			mtime = time.Now().Add(-time.Hour)
		}
		hdr := &tar.Header{Name: e.name, Mode: mode, Typeflag: typ, Linkname: e.link, ModTime: mtime}
		if typ == tar.TypeReg {
			hdr.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if typ == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type layeredOpts struct {
	version    string
	abi        string
	serverHash string
	webHash    string
	nativeHash string
	serverCode string
	webAssets  map[string]string
	nativeCode string
}

type publishedLayered struct {
	manifest    Manifest
	serverAsset string
	webAsset    string
	nativeAsset string
}

func publishLayered(t *testing.T, e *testEnv, o layeredOpts) publishedLayered {
	t.Helper()
	if o.version == "" {
		o.version = newVersion
	}
	if o.abi == "" {
		o.abi = testABI
	}
	if o.serverHash == "" {
		o.serverHash = "srv0000000000001"
	}
	if o.webHash == "" {
		o.webHash = "web0000000000001"
	}
	if o.nativeHash == "" {
		o.nativeHash = "nat0000000000001"
	}
	if o.serverCode == "" {
		o.serverCode = "export const version = " + o.version + ";\n"
	}
	if o.nativeCode == "" {
		o.nativeCode = "sharp-native-binary"
	}
	if o.webAssets == nil {
		o.webAssets = map[string]string{
			"dist/index.html":           "<!doctype html><html>" + strings.Repeat("a", 1200) + "</html>",
			"dist/assets/vendor-111.js": strings.Repeat("console.log('vendor');\n", 100),
			"dist/assets/app-new.js":    strings.Repeat("console.log('"+o.version+"');\n", 100),
			"dist/assets/tiny.js":       "short",
			"dist/assets/icon.png":      strings.Repeat("\x89PNG", 400),
		}
	}

	serverAsset := PonderServerAssetName(o.version)
	webAsset := "ponder-chat-web-" + o.webHash + ".tar.zst"
	nativeAsset := "ponder-chat-native-" + o.nativeHash + "-linux-x64.tar.zst"

	mf := Manifest{
		Version:     o.version,
		Commit:      "commit-" + o.version,
		BuiltAt:     "2026-12-09T17:00:00Z",
		NodeABI:     o.abi,
		NodeVersion: "v24.21.0",
		Arch:        "x64",
		Platform:    "linux",
		PyodideHash: testPyodideHash(sandboxFiles),
		Layers: &ReleaseLayers{
			Server: ReleaseLayer{Asset: serverAsset, Hash: o.serverHash},
			Web:    ReleaseLayer{Asset: webAsset, Hash: o.webHash},
			Native: &ReleaseLayer{Asset: nativeAsset, Hash: o.nativeHash},
		},
	}
	mfBytes, err := json.Marshal(mf)
	if err != nil {
		t.Fatal(err)
	}

	serverEntries := []tarEntry{
		{name: ".output/server/index.mjs", body: o.serverCode},
		{name: ".output/server/cli/bootstrap/dist/cli.mjs", body: "export async function setupDatabase() {}"},
		{name: ".output/server/cli/world-postgres/index.mjs", body: "export function createWorld() {}"},
		{name: "node_modules/.bin/bootstrap", body: "#!/usr/bin/env node\n", mode: 0o755},
		{name: "node_modules/@workflow/world-postgres/package.json", body: `{"name":"@workflow/world-postgres","type":"module","main":"./index.mjs"}`},
		{name: "node_modules/@workflow/world-postgres/index.mjs", body: `export * from "../../../.output/server/cli/world-postgres/index.mjs";`},
		{name: "scripts/invite.ts", body: `import "../.output/server/cli/scripts/invite.js";`},
		{name: "deploy/ponder-chat.service", body: "[Unit]\n"},
		{name: "package.json", body: `{"name":"ponder-chat","type":"module"}`},
		{name: ManifestFile, body: string(mfBytes)},
	}
	for _, name := range pyodideFiles {
		serverEntries = append(serverEntries, tarEntry{name: "sandbox/pyodide/" + name, body: sandboxFiles[name]})
	}

	var webEntries []tarEntry
	for p, body := range o.webAssets {
		webEntries = append(webEntries, tarEntry{name: p, body: body})
	}

	nativeEntries := []tarEntry{
		{name: ".output/server/node_modules/sharp/index.js", body: o.nativeCode},
	}

	e.gh.addRelease("v"+o.version, map[string][]byte{
		ManifestFile: mfBytes,
		serverAsset:  makeTarZst(t, serverEntries),
		webAsset:     makeTarZst(t, webEntries),
		nativeAsset:  makeTarZst(t, nativeEntries),
	}, true)

	return publishedLayered{
		manifest:    mf,
		serverAsset: serverAsset,
		webAsset:    webAsset,
		nativeAsset: nativeAsset,
	}
}

func TestLayeredDeployFreshThenIncrementalReuse(t *testing.T) {
	e := newTestEnv(t)

	// 1. Fresh install: downloads all 3 layers and precompresses dist text files >= 1 KB.
	r1 := publishLayered(t, e, layeredOpts{
		version:    "1.0.0",
		serverHash: "srv0000000000001",
		webHash:    "web0000000000001",
		nativeHash: "nat0000000000001",
	})
	run1 := e.deploy(DeployRequest{Version: "v1.0.0"})
	if run1.Status != store.StatusOK {
		t.Fatalf("v1.0.0 deploy failed: %s (steps=%+v)", run1.Error, run1.Steps)
	}
	if e.gh.downloadCount(r1.serverAsset) != 1 || e.gh.downloadCount(r1.webAsset) != 1 || e.gh.downloadCount(r1.nativeAsset) != 1 {
		t.Fatalf("fresh install should download all 3 layers: server=%d web=%d native=%d",
			e.gh.downloadCount(r1.serverAsset), e.gh.downloadCount(r1.webAsset), e.gh.downloadCount(r1.nativeAsset))
	}
	dir1 := "releases/" + e.currentTarget() + "/"
	// Verify .br and .gz were generated and round-trip cleanly for >= 1KB text files.
	origJS := e.read(dir1 + "dist/assets/vendor-111.js")
	if got := gunzipBytes(t, []byte(e.read(dir1+"dist/assets/vendor-111.js.gz"))); got != origJS {
		t.Errorf("gzipped vendor-111.js mismatch")
	}
	if got := unbrotliBytes(t, []byte(e.read(dir1+"dist/assets/vendor-111.js.br"))); got != origJS {
		t.Errorf("brotli vendor-111.js mismatch")
	}
	// Tiny files and binaries must NOT be precompressed.
	for _, skip := range []string{"dist/assets/tiny.js.br", "dist/assets/tiny.js.gz", "dist/assets/icon.png.br", "dist/assets/icon.png.gz"} {
		if _, err := os.Stat(filepath.Join(e.root, dir1+skip)); !os.IsNotExist(err) {
			t.Errorf("unexpected precompressed file %s", skip)
		}
	}

	// 2. Backend-only commit: web and native hashes unchanged -> ONLY downloads server layer.
	r2 := publishLayered(t, e, layeredOpts{
		version:    "1.0.1",
		serverHash: "srv0000000000002",
		webHash:    "web0000000000001",
		nativeHash: "nat0000000000001",
		serverCode: "export const version = '1.0.1';\n",
	})
	run2 := e.deploy(DeployRequest{Version: "v1.0.1"})
	if run2.Status != store.StatusOK {
		t.Fatalf("v1.0.1 deploy failed: %s (steps=%+v)", run2.Error, run2.Steps)
	}
	if e.gh.downloadCount(r2.serverAsset) != 1 {
		t.Errorf("backend-only deploy should download server layer once, got %d", e.gh.downloadCount(r2.serverAsset))
	}
	if e.gh.downloadCount(r2.webAsset) != 1 {
		// r2.webAsset has the same name as r1.webAsset, so total count stays 1 (not 2).
		t.Errorf("backend-only deploy should reuse web layer, download count = %d", e.gh.downloadCount(r2.webAsset))
	}
	if e.gh.downloadCount(r2.nativeAsset) != 1 {
		t.Errorf("backend-only deploy should reuse native layer, download count = %d", e.gh.downloadCount(r2.nativeAsset))
	}
	dir2 := "releases/" + e.currentTarget() + "/"
	if got := e.read(dir2 + ".output/server/index.mjs"); !strings.Contains(got, "1.0.1") {
		t.Errorf("server code not updated: %q", got)
	}
	if got := e.read(dir2 + ".output/server/node_modules/sharp/index.js"); got != "sharp-native-binary" {
		t.Errorf("native layer not reused: %q", got)
	}
	if got := e.read(dir2 + "dist/assets/vendor-111.js"); got != origJS {
		t.Errorf("web layer not reused")
	}

	// 3. Frontend-only commit: server and native hashes unchanged -> ONLY downloads web layer!
	r3 := publishLayered(t, e, layeredOpts{
		version:    "1.0.2",
		serverHash: "srv0000000000002",
		webHash:    "web0000000000002",
		nativeHash: "nat0000000000001",
		webAssets: map[string]string{
			"dist/index.html":           "<!doctype html><html>v1.0.2 " + strings.Repeat("b", 1200) + "</html>",
			"dist/assets/vendor-111.js": origJS, // identical to v1.0.1 -> .br/.gz reused!
			"dist/assets/app-102.js":    strings.Repeat("console.log('1.0.2');\n", 100),
		},
	})
	run3 := e.deploy(DeployRequest{Version: "v1.0.2"})
	if run3.Status != store.StatusOK {
		t.Fatalf("v1.0.2 deploy failed: %s (steps=%+v)", run3.Error, run3.Steps)
	}
	if e.gh.downloadCount(r3.serverAsset) != 0 {
		t.Errorf("frontend-only deploy should skip downloading server layer, got %d", e.gh.downloadCount(r3.serverAsset))
	}
	if e.gh.downloadCount(r3.webAsset) != 1 {
		t.Errorf("frontend-only deploy should download new web layer once, got %d", e.gh.downloadCount(r3.webAsset))
	}
	if e.gh.downloadCount(r3.nativeAsset) != 1 {
		t.Errorf("frontend-only deploy should reuse native layer, download count = %d", e.gh.downloadCount(r3.nativeAsset))
	}
	dir3 := "releases/" + e.currentTarget() + "/"
	// Manifest must reflect 1.0.2 without mutating 1.0.1's manifest on disk.
	mf3, err := readManifest(filepath.Join(e.root, dir3))
	if err != nil || mf3.Version != "1.0.2" {
		t.Fatalf("v1.0.2 manifest = %+v, err=%v", mf3, err)
	}
	mf2, err := readManifest(filepath.Join(e.root, dir2))
	if err != nil || mf2.Version != "1.0.1" {
		t.Fatalf("v1.0.1 manifest was mutated: %+v, err=%v", mf2, err)
	}
	// Precompress step reused vendor-111.js (.br/.gz) and compressed the 2 changed files (index.html, app-102.js).
	if s := stepByName(t, run3, StepPrepare); !strings.Contains(s.Message, "2 new, 1 reused") {
		t.Errorf("prepare step = %q, want '2 new, 1 reused'", s.Message)
	}
	// Reused server layer preserves root node_modules shims (bootstrap + @workflow/world-postgres).
	if got := e.read(dir3 + "node_modules/@workflow/world-postgres/index.mjs"); !strings.Contains(got, "world-postgres/index.mjs") {
		t.Errorf("world-postgres shim missing after server layer reuse: %q", got)
	}
}

func TestLayeredPreflightFailsFastOnABIMismatchWithoutDownloadingLayers(t *testing.T) {
	e := newTestEnv(t)
	r := publishLayered(t, e, layeredOpts{version: "2.0.0", abi: "127"})

	run := e.deploy(DeployRequest{Version: "v2.0.0"})
	if run.Status != store.StatusFailed {
		t.Fatalf("status = %q, want failed", run.Status)
	}
	if s := stepByName(t, run, StepPreflight); s.Status != store.StepFailed || !strings.Contains(s.Message, "Node ABI mismatch") {
		t.Errorf("preflight = %+v, want ABI mismatch", s)
	}
	if e.gh.downloadCount(r.serverAsset) != 0 || e.gh.downloadCount(r.webAsset) != 0 || e.gh.downloadCount(r.nativeAsset) != 0 {
		t.Errorf("layers downloaded despite preflight ABI mismatch: server=%d web=%d native=%d",
			e.gh.downloadCount(r.serverAsset), e.gh.downloadCount(r.webAsset), e.gh.downloadCount(r.nativeAsset))
	}
}

func TestLayeredRetryReusesAllCachedStageArchives(t *testing.T) {
	e := newTestEnv(t)
	r := publishLayered(t, e, layeredOpts{version: "3.0.0"})

	e.sys.applyErr = errors.New("boom")
	first := e.deploy(DeployRequest{Version: "v3.0.0"})
	if first.Status != store.StatusFailed {
		t.Fatalf("first status = %q, want failed", first.Status)
	}
	if e.gh.downloadCount(r.serverAsset) != 1 || e.gh.downloadCount(r.webAsset) != 1 || e.gh.downloadCount(r.nativeAsset) != 1 {
		t.Fatalf("expected 1 download per layer on first try")
	}

	e.sys.applyErr = nil
	second := e.deploy(DeployRequest{Version: "v3.0.0"})
	if second.Status != store.StatusOK {
		t.Fatalf("second status = %q: %s", second.Status, second.Error)
	}
	if e.gh.downloadCount(r.serverAsset) != 1 || e.gh.downloadCount(r.webAsset) != 1 || e.gh.downloadCount(r.nativeAsset) != 1 {
		t.Errorf("retry re-downloaded layers: server=%d web=%d native=%d",
			e.gh.downloadCount(r.serverAsset), e.gh.downloadCount(r.webAsset), e.gh.downloadCount(r.nativeAsset))
	}
	if entries, _ := os.ReadDir(filepath.Join(e.root, ".staging")); len(entries) != 0 {
		t.Errorf(".staging not cleaned up after retry: %v", entries)
	}
}

func TestExtractTarZstRefusesUnsafeEntries(t *testing.T) {
	cases := map[string][]tarEntry{
		"dot-dot":          {{name: "../evil", body: "x"}},
		"absolute":         {{name: "/tmp/evil", body: "x"}},
		"escaping symlink": {{name: "a/link", typ: tar.TypeSymlink, link: "../../outside"}},
		"hardlink out":     {{name: "h", typ: tar.TypeLink, link: "../outside"}},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			parent := t.TempDir()
			src := filepath.Join(t.TempDir(), "layer.tar.zst")
			if err := os.WriteFile(src, makeTarZst(t, entries), 0o644); err != nil {
				t.Fatal(err)
			}
			if err := extractTarZstInto(src, filepath.Join(parent, "release")); err == nil {
				t.Fatalf("extractTarZstInto accepted unsafe entry %+v", entries)
			}
		})
	}
}

func TestListReleasesDetectsLayeredAndLegacy(t *testing.T) {
	e := newTestEnv(t)
	publishLayered(t, e, layeredOpts{version: "1.3.0"})
	e.publish("1.2.0", ponderTarball(t, tarballOpts{version: "1.2.0"}))

	list, err := e.manager().ListReleases(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	byTag := map[string]ReleaseInfo{}
	for _, r := range list.PonderReleases {
		byTag[r.Tag] = r
	}
	if r := byTag["v1.3.0"]; !r.HasAsset || r.AssetName != PonderServerAssetName("1.3.0") {
		t.Errorf("layered v1.3.0 = %+v", r)
	}
	if r := byTag["v1.2.0"]; !r.HasAsset || r.AssetName != PonderAssetName("1.2.0") {
		t.Errorf("legacy v1.2.0 = %+v", r)
	}
}

func gunzipBytes(t *testing.T, data []byte) string {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func unbrotliBytes(t *testing.T, data []byte) string {
	t.Helper()
	r := brotli.NewReader(bytes.NewReader(data))
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}
