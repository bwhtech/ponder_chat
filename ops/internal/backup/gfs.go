package backup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// GFS tiers. Each is a leading key prefix so one bucket lifecycle rule per
// tier covers every instance.
const (
	TierDaily   = "daily"
	TierWeekly  = "weekly"
	TierMonthly = "monthly"
	TierYearly  = "yearly"
	TierManual  = "manual"
)

// Tiers lists every tier, in display order.
var Tiers = []string{TierDaily, TierWeekly, TierMonthly, TierYearly, TierManual}

// TiersFor returns the tiers a backup made at t goes to. The first tier is
// the upload target; the rest are server-side copies of it.
func TiersFor(trigger string, t time.Time, yearlyEnabled bool) []string {
	if trigger != store.TriggerScheduled {
		return []string{TierManual}
	}
	t = t.UTC()
	tiers := []string{TierDaily}
	if t.Weekday() == time.Sunday {
		tiers = append(tiers, TierWeekly)
	}
	if t.Day() == 1 {
		tiers = append(tiers, TierMonthly)
		if t.Month() == time.January && yearlyEnabled {
			tiers = append(tiers, TierYearly)
		}
	}
	return tiers
}

// ObjectKey is <tier>/<instance>/<dump name>.age.
func ObjectKey(tier, instanceID, dumpName string) string {
	return tier + "/" + instanceID + "/" + dumpName + ".age"
}

// dumpName is ponder_chat-YYYYMMDD-HHMMSS-<trigger>.dump.
func dumpName(t time.Time, trigger string) string {
	return "ponder_chat-" + t.UTC().Format("20060102-150405") + "-" + trigger + ".dump"
}

// upload puts the encrypted dump in its first tier and copies it to the
// others, re-uploading when the store has no server-side copy.
func (m *Manager) upload(ctx context.Context, run *store.BackupRun, name, path string, enc *encrypted) error {
	meta, err := m.objectMetadata(ctx, run, enc)
	if err != nil {
		return err
	}
	tiers := TiersFor(run.Trigger, run.StartedAt, m.opts.Backup.YearlyEnabled)
	first := ObjectKey(tiers[0], m.opts.InstanceID, name)
	if err := m.putFile(ctx, first, path, meta); err != nil {
		return err
	}
	run.S3Keys, run.Tiers = []string{first}, []string{tiers[0]}
	for _, tier := range tiers[1:] {
		key := ObjectKey(tier, m.opts.InstanceID, name)
		if err := m.opts.S3.CopyObject(ctx, first, key); err != nil {
			m.opts.Logger.Warn("s3 copy failed, uploading again", "key", key, "err", err)
			if err := m.putFile(ctx, key, path, meta); err != nil {
				return err
			}
		}
		run.S3Keys, run.Tiers = append(run.S3Keys, key), append(run.Tiers, tier)
	}
	return nil
}

func (m *Manager) putFile(ctx context.Context, key, path string, meta map[string]string) error {
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("backup: open encrypted dump: %w", err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("backup: stat encrypted dump: %w", err)
	}
	return m.opts.S3.PutObject(ctx, key, f, info.Size(), meta)
}

// objectMetadata builds the x-amz-meta-* headers.
func (m *Manager) objectMetadata(ctx context.Context, run *store.BackupRun, enc *encrypted) (map[string]string, error) {
	if run.UnencryptedBytes == nil || enc == nil {
		return nil, errors.New("backup: dump sizes missing")
	}
	var live Metadata
	if m.opts.Metadata != nil {
		var err error
		if live, err = m.opts.Metadata(ctx); err != nil {
			m.opts.Logger.Warn("backup metadata unavailable", "err", err)
		}
	}
	if run.ReleaseVersion == "" {
		run.ReleaseVersion = live.ReleaseVersion
	}
	meta := map[string]string{
		"instance":          m.opts.InstanceID,
		"trigger":           run.Trigger,
		"release":           run.ReleaseVersion,
		"pg_version":        live.PGVersion,
		"unencrypted_bytes": strconv.FormatInt(*run.UnencryptedBytes, 10),
		"encrypted_bytes":   strconv.FormatInt(enc.size, 10),
		"sha256":            enc.sha256,
	}
	if live.ThreadsCount != nil {
		meta["threads_count"] = strconv.FormatInt(*live.ThreadsCount, 10)
	}
	for k, v := range meta {
		if v == "" {
			delete(meta, k)
		}
	}
	return meta, nil
}
