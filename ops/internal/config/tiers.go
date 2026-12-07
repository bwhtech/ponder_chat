package config

// GFS backup tiers. Each is a leading S3 key prefix, so one bucket lifecycle
// rule per tier covers every instance (internal/backup, gfs.go).
const (
	TierDaily   = "daily"
	TierWeekly  = "weekly"
	TierMonthly = "monthly"
	TierYearly  = "yearly"
	TierManual  = "manual"
)

// AllBackupTiers lists every tier, in display order.
func AllBackupTiers() []string {
	return []string{TierDaily, TierWeekly, TierMonthly, TierYearly, TierManual}
}

// BackupTiers lists the tiers an instance writes to: yearly only when
// backup.yearly_enabled is on.
func BackupTiers(yearlyEnabled bool) []string {
	tiers := make([]string, 0, 5)
	for _, tier := range AllBackupTiers() {
		if tier != TierYearly || yearlyEnabled {
			tiers = append(tiers, tier)
		}
	}
	return tiers
}
