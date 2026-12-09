package sysinfo

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// OverviewStore is the part of *store.Store the overview reads.
type OverviewStore interface {
	LatestSuccessfulBackupRun(ctx context.Context) (store.BackupRun, error)
	LatestSuccessfulRestoreTest(ctx context.Context) (store.RestoreTest, error)
	ListSentinelChecks(ctx context.Context) ([]store.SentinelCheck, error)
}

// UpdateInfo names newer releases, when the release manager found any.
type UpdateInfo struct {
	// PonderChat is the newest Ponder Chat release tag, "" when up to date.
	PonderChat string
	// PonderOps is the newest ponder-ops release tag, "" when up to date.
	PonderOps string
}

// Versions is the "versions" object of GET /api/overview.
type Versions struct {
	PonderChat                string `json:"ponderChat"`
	PonderOps                 string `json:"ponderOps"`
	PonderChatUpdateAvailable string `json:"ponderChatUpdateAvailable,omitempty"`
	PonderOpsUpdateAvailable  string `json:"ponderOpsUpdateAvailable,omitempty"`
}

// OverviewSnapshot is GET /api/overview.
type OverviewSnapshot struct {
	Instance          config.PublicInstance `json:"instance"`
	Versions          Versions              `json:"versions"`
	Services          []ServiceState        `json:"services"`
	Host              HostStats             `json:"host"`
	Database          DBStats               `json:"database"`
	Ponder            PonderStatus          `json:"ponder"`
	LatestBackup      *store.BackupRun      `json:"latestBackup"`
	LatestRestoreTest *store.RestoreTest    `json:"latestRestoreTest"`
	Checks            []store.SentinelCheck `json:"checks"`
	CollectedAt       time.Time             `json:"collectedAt"`
}

// Overview collects everything GET /api/overview shows, in parallel. Parts
// that cannot be read (Ponder Chat down, no database) are reported inside the
// snapshot; only an ops.db error is returned.
func (c *Collector) Overview(ctx context.Context, st OverviewStore, opsVersion string, updates UpdateInfo) (*OverviewSnapshot, error) {
	snap := &OverviewSnapshot{
		Instance: config.PublicInstance{
			ID:        c.Config.Instance.ID,
			Domain:    c.Config.Instance.Domain,
			OpsDomain: c.Config.Instance.OpsDomain,
		},
		Versions: Versions{
			PonderOps:                 opsVersion,
			PonderChatUpdateAvailable: updates.PonderChat,
			PonderOpsUpdateAvailable:  updates.PonderOps,
		},
		CollectedAt: time.Now().UTC(),
	}

	var wg sync.WaitGroup
	wg.Go(func() { snap.Services = c.ServiceStates(ctx) })
	wg.Go(func() { snap.Host, _ = c.HostStats(ctx) })
	wg.Go(func() { snap.Database = c.DBStats(ctx) })
	wg.Go(func() { snap.Ponder, _ = c.FetchPonderStatus(ctx) })
	wg.Wait()
	snap.Versions.PonderChat = snap.Ponder.Version

	if run, err := st.LatestSuccessfulBackupRun(ctx); err == nil {
		snap.LatestBackup = &run
	} else if !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	if test, err := st.LatestSuccessfulRestoreTest(ctx); err == nil {
		snap.LatestRestoreTest = &test
	} else if !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	checks, err := st.ListSentinelChecks(ctx)
	if err != nil {
		return nil, err
	}
	snap.Checks = checks
	return snap, nil
}
