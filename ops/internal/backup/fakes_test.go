package backup

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

type fakeObject struct {
	data []byte
	meta map[string]string
	at   time.Time
}

// fakeS3 is an in-memory bucket. Like the real client it has no delete.
type fakeS3 struct {
	mu       sync.Mutex
	objects  map[string]fakeObject
	puts     []string
	copies   []string
	copyErr  error
	listErr  error
	presigns []string
}

func newFakeS3() *fakeS3 { return &fakeS3{objects: map[string]fakeObject{}} }

func (f *fakeS3) PutObject(_ context.Context, key string, body io.ReadSeeker, size int64, meta map[string]string) error {
	data, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	if int64(len(data)) != size {
		return errors.New("fake s3: size mismatch")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.objects[key] = fakeObject{data: data, meta: meta, at: time.Now()}
	f.puts = append(f.puts, key)
	return nil
}

func (f *fakeS3) CopyObject(_ context.Context, src, dst string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.copyErr != nil {
		return f.copyErr
	}
	obj, ok := f.objects[src]
	if !ok {
		return errors.New("fake s3: no such key")
	}
	f.objects[dst] = obj
	f.copies = append(f.copies, dst)
	return nil
}

func (f *fakeS3) ListObjectsV2(_ context.Context, prefix string) ([]S3Object, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.listErr != nil {
		return nil, f.listErr
	}
	out := []S3Object{}
	for k, o := range f.objects {
		if strings.HasPrefix(k, prefix) {
			out = append(out, S3Object{Key: k, Size: int64(len(o.data)), LastModified: o.at})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

func (f *fakeS3) PresignGetObject(_ context.Context, key string, ttl time.Duration) (string, error) {
	f.presigns = append(f.presigns, key)
	return "https://s3.example/" + key + "?ttl=" + ttl.String(), nil
}

func (f *fakeS3) keys() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	keys := make([]string, 0, len(f.objects))
	for k := range f.objects {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// fakeDumper writes fixed bytes, optionally blocking until release closes.
type fakeDumper struct {
	data    []byte
	calls   int
	release chan struct{}
	started chan struct{}
	once    sync.Once
	dumpErr error
}

func (d *fakeDumper) Dump(_ context.Context, dsn, out string) error {
	d.calls++
	if d.started != nil {
		d.once.Do(func() { close(d.started) })
	}
	if d.release != nil {
		<-d.release
	}
	if d.dumpErr != nil {
		return d.dumpErr
	}
	return os.WriteFile(out, d.data, 0o600)
}

func (d *fakeDumper) Verify(_ context.Context, path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(b, d.data) {
		return errors.New("fake dumper: verify mismatch")
	}
	return nil
}

type fakeRestorer struct {
	paths []string
	// contents is what each restored file held when the restore ran.
	contents [][]byte
	counts   RestoreCounts
	err      error
	// started and release, when set, hold the restore until release closes.
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (r *fakeRestorer) RunRestoreTest(_ context.Context, path string) (*RestoreCounts, error) {
	r.paths = append(r.paths, path)
	data, _ := os.ReadFile(path)
	r.contents = append(r.contents, data)
	if r.started != nil {
		first := false
		r.once.Do(func() { close(r.started); first = true })
		if first {
			<-r.release
		}
	}
	if r.err != nil {
		return nil, r.err
	}
	c := r.counts
	return &c, nil
}

type harness struct {
	m        *Manager
	st       *store.Store
	s3       *fakeS3
	dumper   *fakeDumper
	restorer *fakeRestorer
	dir      string
	identity *age.X25519Identity
	now      time.Time
}

var dumpBytes = []byte("PGDMP fake custom-format archive \x00\x01\x02 with binary bytes")

func i64(n int64) *int64 { return &n }

// newHarness builds a Manager with fakes. mutate edits the options first.
func newHarness(t *testing.T, now time.Time, mutate func(*Options)) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "ops.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{
		st:       st,
		s3:       newFakeS3(),
		dumper:   &fakeDumper{data: dumpBytes},
		restorer: &fakeRestorer{counts: RestoreCounts{ThreadsCount: i64(42), UsersCount: i64(7), WorkspacesCount: i64(3), MemoriesCount: i64(11)}},
		dir:      filepath.Join(t.TempDir(), "backups"),
		identity: id,
		now:      now,
	}
	opts := Options{
		InstanceID: "acme",
		DSN:        "postgres://ponder_backup:s3cret@127.0.0.1:5432/ponder_chat",
		Backup: config.BackupConfig{
			Schedule:           "02:15",
			RestoreTestWeekday: "sunday",
			LocalDir:           h.dir,
			LocalKeep:          14,
			AgeRecipients:      []string{id.Recipient().String()},
		},
		Store:    st,
		S3:       h.s3,
		Dumper:   h.dumper,
		Restorer: h.restorer,
		Metadata: func(context.Context) (Metadata, error) {
			return Metadata{ReleaseVersion: "v9.9.9", PGVersion: "16.4", ThreadsCount: i64(42)}, nil
		},
		Now:    func() time.Time { return h.now },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if mutate != nil {
		mutate(&opts)
	}
	if h.m, err = New(opts); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *harness) decrypt(t *testing.T, data []byte) []byte {
	t.Helper()
	r, err := age.Decrypt(bytes.NewReader(data), h.identity)
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func dirNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func utc(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}
