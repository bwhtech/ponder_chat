package backup

import (
	"context"
	"errors"
	"path"
	"regexp"
	"sort"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// ErrOffsiteDisabled is returned when S3 is not configured.
var ErrOffsiteDisabled = errors.New("backup: offsite backups are not configured (backup.s3.bucket is empty)")

// BackupInventory is the GET /api/backups payload.
type BackupInventory struct {
	S3Enabled    bool                   `json:"s3Enabled"`
	S3Error      string                 `json:"s3Error,omitempty"`
	Tiers        map[string]TierSummary `json:"tiers"`
	S3Objects    []S3Backup             `json:"s3Objects"`
	LocalDumps   []LocalDump            `json:"localDumps"`
	Runs         []store.BackupRun      `json:"runs"`
	RestoreTests []store.RestoreTest    `json:"restoreTests"`
}

// TierSummary counts the offsite backups in one tier.
type TierSummary struct {
	Count  int        `json:"count"`
	Latest *time.Time `json:"latest,omitempty"`
}

// S3Backup is one offsite backup object.
type S3Backup struct {
	Key            string    `json:"key"`
	Tier           string    `json:"tier"`
	Filename       string    `json:"filename"`
	SizeBytes      int64     `json:"sizeBytes"`
	LastModified   time.Time `json:"lastModified"`
	ReleaseVersion string    `json:"releaseVersion,omitempty"`
	Trigger        string    `json:"trigger,omitempty"`
	SHA256         string    `json:"sha256,omitempty"`
}

const inventoryRunLimit = 200

// ListBackups gathers S3 objects, local dumps and recent history. An S3
// failure is reported in S3Error; the rest is still returned.
func (m *Manager) ListBackups(ctx context.Context) (*BackupInventory, error) {
	inv := &BackupInventory{S3Enabled: m.OffsiteEnabled(), Tiers: map[string]TierSummary{}, S3Objects: []S3Backup{}}
	for _, tier := range Tiers {
		inv.Tiers[tier] = TierSummary{}
	}
	var err error
	if inv.Runs, err = m.opts.Store.ListBackupRuns(ctx, inventoryRunLimit); err != nil {
		return nil, err
	}
	if inv.RestoreTests, err = m.opts.Store.ListRestoreTests(ctx, 50); err != nil {
		return nil, err
	}
	if inv.LocalDumps, err = m.localDumps(); err != nil {
		return nil, err
	}
	if m.opts.S3 == nil {
		inv.S3Error = ErrOffsiteDisabled.Error()
		return inv, nil
	}
	if inv.S3Objects, err = m.listS3(ctx, inv.Runs); err != nil {
		inv.S3Error = err.Error()
		inv.S3Objects = []S3Backup{}
	}
	summarizeTiers(inv)
	return inv, nil
}

// listS3 lists every tier prefix of this instance, newest first. Release
// and sha256 come from the backup run that uploaded the key.
func (m *Manager) listS3(ctx context.Context, runs []store.BackupRun) ([]S3Backup, error) {
	byKey := map[string]store.BackupRun{}
	for _, r := range runs {
		for _, k := range r.S3Keys {
			byKey[k] = r
		}
	}
	out := []S3Backup{}
	for _, tier := range Tiers {
		objects, err := m.opts.S3.ListObjectsV2(ctx, tier+"/"+m.opts.InstanceID+"/")
		if err != nil {
			return nil, err
		}
		for _, o := range objects {
			b := S3Backup{Key: o.Key, Tier: tier, Filename: path.Base(o.Key), SizeBytes: o.Size, LastModified: o.LastModified.UTC()}
			if match := s3DumpFile.FindStringSubmatch(b.Filename); match != nil {
				b.Trigger = match[1]
			}
			if r, ok := byKey[o.Key]; ok {
				b.ReleaseVersion, b.SHA256 = r.ReleaseVersion, r.SHA256
			}
			out = append(out, b)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].LastModified.After(out[j].LastModified) })
	return out, nil
}

func summarizeTiers(inv *BackupInventory) {
	for _, b := range inv.S3Objects {
		s := inv.Tiers[b.Tier]
		s.Count++
		if s.Latest == nil || b.LastModified.After(*s.Latest) {
			t := b.LastModified
			s.Latest = &t
		}
		inv.Tiers[b.Tier] = s
	}
}

var s3DumpFile = regexp.MustCompile(`^ponder_chat-\d{8}-\d{6}-(scheduled|manual|pre-update)\.dump\.age$`)
