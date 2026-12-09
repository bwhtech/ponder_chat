package release

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ErrChecksum means a download does not match checksums.txt.
var ErrChecksum = errors.New("sha256 does not match checksums.txt")

// parseChecksums reads `sha256sum` output: "<hex>  <name>" or "<hex> *<name>".
func parseChecksums(data []byte) (map[string]string, error) {
	sums := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(string(data)))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) != 2 {
			return nil, fmt.Errorf("checksums.txt: bad line %q", line)
		}
		sum := strings.ToLower(fields[0])
		if len(sum) != 64 {
			return nil, fmt.Errorf("checksums.txt: %q is not a sha256", fields[0])
		}
		if _, err := hex.DecodeString(sum); err != nil {
			return nil, fmt.Errorf("checksums.txt: %q is not a sha256", fields[0])
		}
		sums[strings.TrimPrefix(fields[1], "*")] = sum
	}
	return sums, sc.Err()
}

// sha256File returns the hex sha256 of the file at p.
func sha256File(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// maxExtractBytes bounds a release's unpacked size (a gzip bomb guard).
const maxExtractBytes = 8 << 30

// extractTarGz unpacks the gzipped tarball at src into dest, which must not
// exist yet. Every write goes through an os.Root, so no entry, however
// named, and no symlink planted by an earlier entry can write outside dest.
// Entries with absolute names or ".." components are refused outright, and
// so is any symlink that points outside dest. Modes keep only permission
// bits; regular files keep their mtimes.
func extractTarGz(src, dest string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("not a gzip file: %w", err)
	}
	defer gz.Close()

	if err := os.Mkdir(dest, 0o755); err != nil {
		return err
	}
	root, err := os.OpenRoot(dest)
	if err != nil {
		return err
	}
	defer root.Close()

	tr := tar.NewReader(gz)
	var total int64
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("read tarball: %w", err)
		}
		name, err := safeEntryName(hdr.Name)
		if err != nil {
			return err
		}
		if name == "." {
			continue
		}
		if dir := path.Dir(name); dir != "." {
			if err := root.MkdirAll(dir, 0o755); err != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, err)
			}
		}
		mode := fs.FileMode(hdr.Mode).Perm()
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := root.MkdirAll(name, 0o755); err != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, err)
			}
			if mode != 0 {
				_ = root.Chmod(name, mode|0o700)
			}
		case tar.TypeReg:
			total += hdr.Size
			if total > maxExtractBytes {
				return fmt.Errorf("tarball unpacks to more than %d bytes", int64(maxExtractBytes))
			}
			if err := removeLeaf(root, name); err != nil {
				return err
			}
			out, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode|0o600)
			if err != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, err)
			}
			_, copyErr := io.CopyN(out, tr, hdr.Size)
			closeErr := out.Close()
			if copyErr != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, copyErr)
			}
			if closeErr != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, closeErr)
			}
			_ = root.Chmod(name, mode|0o600)
			if !hdr.ModTime.IsZero() {
				_ = root.Chtimes(name, hdr.ModTime, hdr.ModTime)
			}
		case tar.TypeSymlink:
			if err := checkSymlinkTarget(name, hdr.Linkname); err != nil {
				return err
			}
			if err := removeLeaf(root, name); err != nil {
				return err
			}
			if err := root.Symlink(hdr.Linkname, name); err != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, err)
			}
		case tar.TypeLink:
			target, err := safeEntryName(hdr.Linkname)
			if err != nil {
				return err
			}
			if err := removeLeaf(root, name); err != nil {
				return err
			}
			if err := root.Link(target, name); err != nil {
				return fmt.Errorf("extract %s: %w", hdr.Name, err)
			}
		case tar.TypeXGlobalHeader, tar.TypeXHeader:
			// PAX metadata: tar.Reader already applied it.
		default:
			return fmt.Errorf("tarball entry %s has unsupported type %q", hdr.Name, hdr.Typeflag)
		}
	}
	return verifySymlinksInside(dest)
}

// safeEntryName cleans a tar entry name and refuses absolute names and any
// ".." component (zip-slip).
func safeEntryName(name string) (string, error) {
	if name == "" || strings.HasPrefix(name, "/") || strings.Contains(name, `\`) {
		return "", fmt.Errorf("unsafe path in tarball: %q", name)
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return "", fmt.Errorf("unsafe path in tarball: %q", name)
		}
	}
	return path.Clean(name), nil
}

// checkSymlinkTarget refuses absolute targets and relative ones that leave
// the extraction root, judged from the link's own directory.
func checkSymlinkTarget(name, target string) error {
	if target == "" || path.IsAbs(target) || strings.Contains(target, `\`) {
		return fmt.Errorf("unsafe symlink in tarball: %s -> %q", name, target)
	}
	resolved := path.Clean(path.Join(path.Dir(name), target))
	if resolved == ".." || strings.HasPrefix(resolved, "../") {
		return fmt.Errorf("unsafe symlink in tarball: %s -> %q leaves the release", name, target)
	}
	return nil
}

// verifySymlinksInside resolves every symlink under dest and refuses one
// that, through other symlinks, lands outside dest.
func verifySymlinksInside(dest string) error {
	realDest, err := filepath.EvalSymlinks(dest)
	if err != nil {
		return err
	}
	return filepath.WalkDir(dest, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink == 0 {
			return nil
		}
		resolved, err := filepath.EvalSymlinks(p)
		if err != nil {
			return nil // dangling: its target was checked lexically
		}
		if !within(realDest, resolved) {
			return fmt.Errorf("unsafe symlink in tarball: %s resolves outside the release", p)
		}
		return nil
	})
}

func within(dir, p string) bool {
	rel, err := filepath.Rel(dir, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../") && !filepath.IsAbs(rel)
}

// removeLeaf removes a non-directory entry at name, so a later tar entry
// replaces an earlier one instead of writing through it.
func removeLeaf(root *os.Root, name string) error {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fmt.Errorf("tarball entry %s replaces a directory", name)
	}
	return root.Remove(name)
}

// copyTree copies src to dst like `cp -a`: modes, mtimes and symlinks are
// kept. dst must not exist.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			if err := os.Mkdir(target, info.Mode().Perm()|0o700); err != nil {
				return err
			}
		case d.Type()&fs.ModeSymlink != 0:
			link, err := os.Readlink(p)
			if err != nil {
				return err
			}
			return os.Symlink(link, target)
		case d.Type().IsRegular():
			if err := copyFile(p, target, info, false); err != nil {
				return err
			}
		}
		return nil
	})
}

// copyFile copies one regular file, keeping its mode and mtime (`cp -p`).
// With noClobber, an existing target is left alone and the error wraps fs.ErrExist.
func copyFile(src, dst string, info fs.FileInfo, noClobber bool) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	flags := os.O_WRONLY | os.O_CREATE | os.O_TRUNC
	if noClobber {
		flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
	}
	out, err := os.OpenFile(dst, flags, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Chmod(dst, info.Mode().Perm()); err != nil {
		return err
	}
	return os.Chtimes(dst, info.ModTime(), info.ModTime())
}

// carryOverAssets copies files modified within maxAge from prevAssets into
// newAssets, keeping mtimes and never replacing a file the new release has.
// It returns how many files it copied.
func carryOverAssets(prevAssets, newAssets string, maxAge time.Duration, now time.Time) (int, error) {
	if _, err := os.Stat(prevAssets); errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err := os.MkdirAll(newAssets, 0o755); err != nil {
		return 0, err
	}
	cutoff := now.Add(-maxAge)
	copied := 0
	err := filepath.WalkDir(prevAssets, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.ModTime().After(cutoff) {
			return nil
		}
		rel, err := filepath.Rel(prevAssets, p)
		if err != nil {
			return err
		}
		target := filepath.Join(newAssets, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		err = copyFile(p, target, info, true)
		if errors.Is(err, fs.ErrExist) {
			return nil
		}
		if err != nil {
			return err
		}
		copied++
		return nil
	})
	return copied, err
}

// swapSymlink points link at target atomically: a temporary symlink beside
// it is renamed over it, so `link` is never missing.
func swapSymlink(target, link string) error {
	tmp := fmt.Sprintf("%s.tmp-%s", link, randomSuffix())
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, link); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func randomSuffix() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// releaseDirNames returns the directory names under releasesDir, newest
// first by name (they start with a UTC timestamp). Hidden entries are left
// out. mtimes are never used: extracting a tarball can change them.
func releaseDirNames(releasesDir string) ([]string, error) {
	entries, err := os.ReadDir(releasesDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			names = append(names, e.Name())
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	return names, nil
}

// pruneReleases keeps the newest `keep` release directories by name and
// always keeps the protected ones; it returns the names it removed.
func pruneReleases(releasesDir string, keep int, protected ...string) ([]string, error) {
	names, err := releaseDirNames(releasesDir)
	if err != nil {
		return nil, err
	}
	isProtected := map[string]bool{}
	for _, p := range protected {
		if p != "" {
			isProtected[p] = true
		}
	}
	var removed []string
	var errs []error
	for i, name := range names {
		if i < keep || isProtected[name] {
			continue
		}
		if err := os.RemoveAll(filepath.Join(releasesDir, name)); err != nil {
			errs = append(errs, err)
			continue
		}
		removed = append(removed, name)
	}
	return removed, errors.Join(errs...)
}
