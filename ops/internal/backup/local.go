package backup

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"time"
)

// LocalDump is one dump file in backup.local_dir.
type LocalDump struct {
	Filename   string    `json:"filename"`
	Path       string    `json:"path"`
	SizeBytes  int64     `json:"sizeBytes"`
	ModifiedAt time.Time `json:"modifiedAt"`
	Encrypted  bool      `json:"encrypted"`
	// takenAt comes from the name; it orders dumps for pruning.
	takenAt time.Time
}

// dumpFile matches our dumps and the older backup.sh ones
// (ponder_chat-YYYYMMDD-HHMM.dump, no seconds or trigger).
var dumpFile = regexp.MustCompile(`^ponder_chat-(\d{8})-(\d{6}|\d{4})(?:-(scheduled|manual|pre-update))?\.dump(\.age)?$`)

// LocalDumpPath returns the path of the local dump called filename. It
// refuses anything that is not a plain dump file name in local_dir.
func (m *Manager) LocalDumpPath(filename string) (string, error) {
	if filename == "" || filename != filepath.Base(filename) || !dumpFile.MatchString(filename) {
		return "", fmt.Errorf("backup: %q is not a dump file name", filename)
	}
	path := filepath.Join(m.opts.Backup.LocalDir, filename)
	info, err := os.Lstat(path)
	if err != nil {
		return "", fmt.Errorf("backup: local dump %s: %w", filename, err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("backup: local dump %s is not a regular file", filename)
	}
	return path, nil
}

// localDumps lists dumps in local_dir, newest first.
func (m *Manager) localDumps() ([]LocalDump, error) {
	entries, err := os.ReadDir(m.opts.Backup.LocalDir)
	if errors.Is(err, os.ErrNotExist) {
		return []LocalDump{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("backup: read local dir: %w", err)
	}
	dumps := []LocalDump{}
	for _, e := range entries {
		match := dumpFile.FindStringSubmatch(e.Name())
		if match == nil || !e.Type().IsRegular() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		dumps = append(dumps, LocalDump{
			Filename:   e.Name(),
			Path:       filepath.Join(m.opts.Backup.LocalDir, e.Name()),
			SizeBytes:  info.Size(),
			ModifiedAt: info.ModTime().UTC(),
			Encrypted:  match[4] != "",
			takenAt:    parseStamp(match[1], match[2]),
		})
	}
	sort.SliceStable(dumps, func(i, j int) bool {
		if !dumps[i].takenAt.Equal(dumps[j].takenAt) {
			return dumps[i].takenAt.After(dumps[j].takenAt)
		}
		return dumps[i].Filename > dumps[j].Filename
	})
	return dumps, nil
}

// pruneLocal keeps the newest local_keep dumps and deletes the rest.
// Files that are not dumps are never touched.
func (m *Manager) pruneLocal() {
	keep := m.opts.Backup.LocalKeep
	if keep < 1 {
		keep = 1
	}
	dumps, err := m.localDumps()
	if err != nil {
		m.opts.Logger.Warn("local prune skipped", "err", err)
		return
	}
	for _, d := range dumps[min(keep, len(dumps)):] {
		if err := os.Remove(d.Path); err != nil {
			m.opts.Logger.Warn("local prune failed", "file", d.Filename, "err", err)
		}
	}
}

func parseStamp(date, clock string) time.Time {
	if len(clock) == 4 {
		clock += "00"
	}
	t, err := time.Parse("20060102150405", date+clock)
	if err != nil {
		return time.Time{}
	}
	return t
}

// workFiles are the temp and final paths for one backup. Temp names start
// with a dot so listing and pruning never see them.
type workFiles struct {
	dir, name        string
	plainTmp, encTmp string
	encFinal         string
}

func newWorkFiles(dir, name string) *workFiles {
	return &workFiles{
		dir:      dir,
		name:     name,
		plainTmp: filepath.Join(dir, "."+name+".tmp"),
		encTmp:   filepath.Join(dir, "."+name+".age.tmp"),
	}
}

// keepLocal moves the plain dump (or the encrypted one) into place.
func (f *workFiles) keepLocal(encryptLocal bool) (string, error) {
	src, dst := f.plainTmp, filepath.Join(f.dir, f.name)
	if encryptLocal {
		src, dst = f.encTmp, dst+".age"
		f.encFinal = dst
	}
	if err := os.Rename(src, dst); err != nil {
		return "", fmt.Errorf("backup: keep local dump: %w", err)
	}
	return dst, nil
}

// keepPlainForRestoreTest moves the plain dump to a hidden name, which
// listing and pruning skip, and returns it. Called after keepLocal kept the
// encrypted one.
func (f *workFiles) keepPlainForRestoreTest() (string, error) {
	dst := filepath.Join(f.dir, "."+f.name+".restore-test")
	if err := os.Rename(f.plainTmp, dst); err != nil {
		return "", fmt.Errorf("backup: keep the plain dump for the restore test: %w", err)
	}
	return dst, nil
}

// encryptedPath is where the .age file is after keepLocal.
func (f *workFiles) encryptedPath() string {
	if f.encFinal != "" {
		return f.encFinal
	}
	return f.encTmp
}

func (f *workFiles) cleanup() {
	// Moved files are already gone; the rest are leftovers of a failure.
	_ = os.Remove(f.plainTmp)
	_ = os.Remove(f.encTmp)
}
