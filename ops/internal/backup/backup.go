// Package backup makes encrypted pg_dump backups, uploads them to S3 under
// tier-first GFS prefixes (daily/weekly/monthly/yearly/manual), keeps a few
// local dumps, and runs restore tests into a scratch database.
package backup

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// ErrBusy is returned by StartRun when a backup is already running.
var ErrBusy = errors.New("backup: a backup is already running")

// Metadata describes the live install, for x-amz-meta-* headers.
type Metadata struct {
	ReleaseVersion string
	PGVersion      string
	ThreadsCount   *int64
}

// MetadataProvider fetches Metadata. Errors are logged, not fatal.
type MetadataProvider func(ctx context.Context) (Metadata, error)

// Options wires a Manager.
type Options struct {
	InstanceID string
	Backup     config.BackupConfig
	DSN        string
	Store      *store.Store
	// S3 is nil when offsite backups are off (empty bucket).
	S3       S3Client
	Dumper   Dumper
	Restorer RestoreHelper
	Metadata MetadataProvider
	// OnResult, when set, is called after every backup run finishes, ok or
	// failed (main wires it to the sentinel's backup-run alert).
	OnResult func(ctx context.Context, run store.BackupRun, err error)
	Now      func() time.Time
	Logger   *slog.Logger
}

// Manager runs backups and restore tests. Backups are serialized, and so
// are restore tests (they share one scratch database).
type Manager struct {
	opts      Options
	backupMu  chan struct{}
	restoreMu chan struct{}
}

// New checks opts and fills defaults.
func New(opts Options) (*Manager, error) {
	if opts.InstanceID == "" {
		return nil, errors.New("backup: instance id is required")
	}
	if opts.Store == nil {
		return nil, errors.New("backup: store is required")
	}
	if opts.Backup.LocalDir == "" {
		return nil, errors.New("backup: backup.local_dir is required")
	}
	if opts.Dumper == nil {
		opts.Dumper = PGDumper{}
	}
	if opts.Restorer == nil {
		opts.Restorer = SudoRestoreHelper{}
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	return &Manager{opts: opts, backupMu: make(chan struct{}, 1), restoreMu: make(chan struct{}, 1)}, nil
}

// NewFromConfig builds a Manager with the real S3 client (when a bucket is
// set), pg_dump and the sudo restore helper.
func NewFromConfig(ctx context.Context, cfg *config.Config, st *store.Store, meta MetadataProvider) (*Manager, error) {
	opts := Options{
		InstanceID: cfg.Instance.ID,
		Backup:     cfg.Backup,
		DSN:        cfg.Ponder.DBDSN,
		Store:      st,
		Metadata:   meta,
	}
	if cfg.Backup.S3.Bucket != "" {
		client, err := NewS3Client(ctx, cfg.Backup.S3)
		if err != nil {
			return nil, err
		}
		opts.S3 = client
	}
	return New(opts)
}

// OffsiteEnabled reports whether backups go to S3.
func (m *Manager) OffsiteEnabled() bool { return m.opts.S3 != nil }

// Run makes one backup and waits for it. A second Run waits for the first.
// The returned run is also stored in backup_runs, ok or failed.
func (m *Manager) Run(ctx context.Context, trigger, releaseVersion string) (*store.BackupRun, error) {
	if err := validTrigger(trigger); err != nil {
		return nil, err
	}
	select {
	case m.backupMu <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-m.backupMu }()
	run, err := m.begin(ctx, trigger, releaseVersion)
	if err != nil {
		return nil, err
	}
	return m.finish(ctx, run, m.execute(ctx, run, nil))
}

// runKeepingPlain is Run for the scheduled backup on the restore-test
// weekday. With backup.encrypt_local only the .age file stays, and the age
// private key is not on this server, so the plain dump of this run is kept
// under a hidden name for the restore test. It returns that path ("" when no
// copy was kept); the caller removes it.
func (m *Manager) runKeepingPlain(ctx context.Context, trigger string) (*store.BackupRun, string, error) {
	if err := validTrigger(trigger); err != nil {
		return nil, "", err
	}
	select {
	case m.backupMu <- struct{}{}:
	case <-ctx.Done():
		return nil, "", ctx.Err()
	}
	defer func() { <-m.backupMu }()
	run, err := m.begin(ctx, trigger, "")
	if err != nil {
		return nil, "", err
	}
	plain := ""
	run, err = m.finish(ctx, run, m.execute(ctx, run, &plain))
	return run, plain, err
}

// StartRun records a running backup and finishes it in the background. It
// returns ErrBusy instead of waiting when a backup is already running.
func (m *Manager) StartRun(ctx context.Context, trigger, releaseVersion string) (*store.BackupRun, error) {
	if err := validTrigger(trigger); err != nil {
		return nil, err
	}
	select {
	case m.backupMu <- struct{}{}:
	default:
		return nil, ErrBusy
	}
	run, err := m.begin(ctx, trigger, releaseVersion)
	if err != nil {
		<-m.backupMu
		return nil, err
	}
	snapshot := *run
	go func() {
		defer func() { <-m.backupMu }()
		bg := context.WithoutCancel(ctx)
		_, _ = m.finish(bg, run, m.execute(bg, run, nil))
	}()
	return &snapshot, nil
}

func (m *Manager) begin(ctx context.Context, trigger, releaseVersion string) (*store.BackupRun, error) {
	run := &store.BackupRun{Trigger: trigger, StartedAt: m.opts.Now().UTC(), ReleaseVersion: releaseVersion}
	if err := m.opts.Store.CreateBackupRun(ctx, run); err != nil {
		return nil, err
	}
	return run, nil
}

// finish records the outcome. It writes even if ctx was cancelled.
func (m *Manager) finish(ctx context.Context, run *store.BackupRun, runErr error) (*store.BackupRun, error) {
	finished := m.opts.Now().UTC()
	run.FinishedAt = &finished
	run.Status = store.StatusOK
	if runErr != nil {
		run.Status = store.StatusFailed
		run.Error = runErr.Error()
		m.opts.Logger.Error("backup failed", "id", run.ID, "trigger", run.Trigger, "err", runErr)
	} else {
		m.opts.Logger.Info("backup ok", "id", run.ID, "trigger", run.Trigger, "tiers", run.Tiers)
	}
	err := m.opts.Store.UpdateBackupRun(context.WithoutCancel(ctx), *run)
	if m.opts.OnResult != nil {
		m.opts.OnResult(context.WithoutCancel(ctx), *run, runErr)
	}
	if err != nil {
		return run, errors.Join(runErr, err)
	}
	return run, runErr
}

// execute does the work and fills run as it goes. With keepPlain set and
// backup.encrypt_local on, a backup that succeeds leaves its plain dump at a
// hidden path, written to *keepPlain.
func (m *Manager) execute(ctx context.Context, run *store.BackupRun, keepPlain *string) error {
	cfg := m.opts.Backup
	if cfg.EncryptLocal && len(cfg.AgeRecipients) == 0 {
		return errors.New("backup.encrypt_local is on but backup.age_recipients is empty: refusing to keep a plain dump")
	}
	if err := os.MkdirAll(cfg.LocalDir, 0o750); err != nil {
		return fmt.Errorf("backup: create local dir: %w", err)
	}
	name := dumpName(run.StartedAt, run.Trigger)
	files := newWorkFiles(cfg.LocalDir, name)
	defer files.cleanup()

	size, err := m.dump(ctx, files.plainTmp)
	if err != nil {
		return err
	}
	run.UnencryptedBytes = &size

	var enc *encrypted
	if len(cfg.AgeRecipients) > 0 {
		if enc, err = m.encrypt(files.plainTmp, files.encTmp); err != nil {
			return err
		}
		run.EncryptedBytes, run.SHA256 = &enc.size, enc.sha256
	}

	if run.LocalPath, err = files.keepLocal(cfg.EncryptLocal); err != nil {
		return err
	}
	m.pruneLocal()

	if m.opts.S3 != nil {
		if enc == nil {
			return errors.New("backup.age_recipients is empty: refusing to upload an unencrypted backup off-site")
		}
		if err := m.upload(ctx, run, name, files.encryptedPath(), enc); err != nil {
			return err
		}
	}
	if keepPlain != nil && cfg.EncryptLocal {
		if *keepPlain, err = files.keepPlainForRestoreTest(); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) dump(ctx context.Context, path string) (int64, error) {
	if err := m.opts.Dumper.Dump(ctx, m.opts.DSN, path); err != nil {
		return 0, err
	}
	if err := m.opts.Dumper.Verify(ctx, path); err != nil {
		return 0, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0, fmt.Errorf("backup: stat dump: %w", err)
	}
	return info.Size(), nil
}

func (m *Manager) encrypt(src, dst string) (*encrypted, error) {
	recipients, err := parseRecipients(m.opts.Backup.AgeRecipients)
	if err != nil {
		return nil, err
	}
	enc, err := encryptFile(src, dst, recipients)
	if err != nil {
		return nil, err
	}
	return &enc, nil
}

func validTrigger(trigger string) error {
	switch trigger {
	case store.TriggerScheduled, store.TriggerManual, store.TriggerPreUpdate:
		return nil
	}
	return fmt.Errorf("backup: unknown trigger %q", trigger)
}
