package sentinel

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// Check keys. The first ones are sentinel.sh's, so alert titles read the same.
const (
	CheckHealth          = "health"
	CheckPublic          = "public"
	CheckDisk            = "disk"
	CheckMemory          = "memory"
	CheckBackup          = "backup"
	CheckRestoreTest     = "restore-test"
	CheckFailedReplies   = "failed-replies"
	CheckStuckReplies    = "stuck-replies"
	CheckDegradedReplies = "degraded-replies"
	CheckQueueErrors     = "queue-errors"
	CheckSpend           = "spend"
	CheckGitHubToken     = "github-token"
	// CheckBackupRun is the key internal/backup reports a failed run under
	// (ReportImmediateFailure) and clears on the next good run (ReportRecovery).
	CheckBackupRun = "backup-run"
)

// ServiceUnits are the systemd units checked as service-<unit>.
var ServiceUnits = []string{"ponder-chat", "caddy", "postgresql"}

// RestoreTestMaxAge is how old the last good restore test may be.
const RestoreTestMaxAge = 8 * 24 * time.Hour

// appWindow is how far back the app checks look, as in sentinel.sh.
const appWindow = 15 * time.Minute

// The app checks' queries, as in sentinel.sh. Sessions use UTC (sysinfo.OpenDB).
const (
	sqlFailedReplies = `select count(*) from workflow.workflow_runs where status = 'failed' and updated_at > now() - interval '15 minutes'`
	sqlStuckReplies  = `select count(*) from thread_runs where finished_at is null and started_at < now() - interval '15 minutes'`
	sqlQueueErrors   = `select count(*) from graphile_worker._private_jobs where attempts >= 3 and last_error is not null`
	sqlSpendToday    = `select coalesce(sum(cost_usd), 0)::float8 from runs where created_at >= date_trunc('day', now() at time zone 'utc')`
)

// Result is the outcome of one check.
type Result struct {
	Key string `json:"checkKey"`
	// Status is store.CheckOK, store.CheckFailing or StatusSkipped.
	Status  string `json:"status"`
	Message string `json:"message"`
}

// StatusSkipped is a check that could not tell (its probe failed, or it does
// not apply): its stored state is left as it was.
const StatusSkipped = "skipped"

func ok(key string) Result { return Result{Key: key, Status: store.CheckOK} }

func failing(key, format string, args ...any) Result {
	return Result{Key: key, Status: store.CheckFailing, Message: fmt.Sprintf(format, args...)}
}

func skipped(key string, err error) Result {
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	return Result{Key: key, Status: StatusSkipped, Message: msg}
}

type check struct {
	key string
	run func(ctx context.Context) Result
}

// checks lists every check of sentinel.sh plus restore-test and github-token,
// in the order they run.
func (s *Sentinel) checks() []check {
	var list []check
	for _, unit := range ServiceUnits {
		key := "service-" + unit
		list = append(list, check{key, func(ctx context.Context) Result {
			if s.probes.ServiceActive(ctx, unit) {
				return ok(key)
			}
			return failing(key, "%s is not running. sudo journalctl -u %s -n 50", unit, unit)
		}})
	}
	list = append(list,
		check{CheckHealth, s.checkHealth},
		check{CheckPublic, s.checkPublic},
		check{CheckDisk, s.checkDisk},
		check{CheckMemory, s.checkMemory},
		check{CheckBackup, s.checkBackup},
		check{CheckRestoreTest, s.checkRestoreTest},
		check{CheckFailedReplies, s.countCheck(CheckFailedReplies, sqlFailedReplies,
			"%d replies failed in the last 15 minutes. npx workflow inspect runs --backend @workflow/world-postgres")},
		check{CheckStuckReplies, s.countCheck(CheckStuckReplies, sqlStuckReplies,
			"%d replies have been running for over 15 minutes.")},
		check{CheckDegradedReplies, s.checkDegraded},
		check{CheckQueueErrors, s.countCheck(CheckQueueErrors, sqlQueueErrors,
			"%d workflow jobs failed 3 times or more.")},
		check{CheckSpend, s.checkSpend},
		check{CheckGitHubToken, s.checkGitHubToken},
	)
	return list
}

func (s *Sentinel) internalHost() string {
	u, err := url.Parse(s.cfg.Ponder.InternalURL)
	if err != nil || u.Host == "" {
		return s.cfg.Ponder.InternalURL
	}
	return u.Host
}

func (s *Sentinel) checkHealth(ctx context.Context) Result {
	base := strings.TrimRight(s.cfg.Ponder.InternalURL, "/")
	if err := s.probes.HTTPHealth(ctx, base+"/health", 5*time.Second); err != nil {
		return failing(CheckHealth, "The app does not answer /health on %s.", s.internalHost())
	}
	status, err := s.probes.PonderStatus(ctx)
	if err != nil {
		return failing(CheckHealth, "The app does not answer /_internal/status on %s: %v", s.internalHost(), err)
	}
	if !status.Healthy() {
		return failing(CheckHealth, "The app is not ready: %s. sudo journalctl -u ponder-chat -n 50", strings.Join(status.Problems(), ", "))
	}
	return ok(CheckHealth)
}

func (s *Sentinel) checkPublic(ctx context.Context) Result {
	domain := s.cfg.Instance.Domain
	if domain == "" {
		return skipped(CheckPublic, nil)
	}
	if err := s.probes.HTTPHealth(ctx, "https://"+domain+"/health", 10*time.Second); err != nil {
		return failing(CheckPublic, "https://%s/health does not answer: Caddy, DNS or the certificate.", domain)
	}
	return ok(CheckPublic)
}

func (s *Sentinel) checkDisk(context.Context) Result {
	d, err := s.probes.Disk()
	if err != nil {
		return skipped(CheckDisk, err)
	}
	if pct := d.DFPercent(); pct >= s.cfg.Sentinel.DiskAlertPercent {
		return failing(CheckDisk, "The disk is %d%% full.", pct)
	}
	return ok(CheckDisk)
}

func (s *Sentinel) checkMemory(context.Context) Result {
	m, err := s.probes.Memory()
	if err != nil {
		return skipped(CheckMemory, err)
	}
	if m.AvailablePercent() < s.cfg.Sentinel.MemoryMinFreePercent {
		return failing(CheckMemory, "Less than %d%% of memory is free.", s.cfg.Sentinel.MemoryMinFreePercent)
	}
	return ok(CheckMemory)
}

// backupTime is when a run ended, or began when it has no end.
func backupTime(run store.BackupRun) time.Time {
	if run.FinishedAt != nil {
		return *run.FinishedAt
	}
	return run.StartedAt
}

// recentBackupRuns is how many runs the backup checks look through.
const recentBackupRuns = 500

func (s *Sentinel) checkBackup(ctx context.Context) Result {
	runs, err := s.store.ListBackupRuns(ctx, recentBackupRuns)
	if err != nil {
		return skipped(CheckBackup, err)
	}
	maxAge := time.Duration(s.cfg.Sentinel.BackupMaxAgeHours) * time.Hour
	now := s.now()
	var latest, latestOffsite *store.BackupRun
	for i := range runs {
		if runs[i].Status != store.StatusOK {
			continue
		}
		if latest == nil {
			latest = &runs[i]
		}
		if latestOffsite == nil && len(runs[i].S3Keys) > 0 {
			latestOffsite = &runs[i]
		}
	}
	if latest == nil || now.Sub(backupTime(*latest)) >= maxAge {
		return failing(CheckBackup, "No backup in the last %d hours. sudo journalctl -u ponder-ops", s.cfg.Sentinel.BackupMaxAgeHours)
	}
	if s.s3Configured() && (latestOffsite == nil || now.Sub(backupTime(*latestOffsite)) >= maxAge) {
		return failing(CheckBackup, "No backup reached S3 in the last %d hours. sudo journalctl -u ponder-ops", s.cfg.Sentinel.BackupMaxAgeHours)
	}
	return ok(CheckBackup)
}

func (s *Sentinel) s3Configured() bool {
	return s.cfg.Backup.S3.Bucket != ""
}

// checkRestoreTest wants a good restore test in the last 8 days. Until the
// first one, the clock starts at the oldest backup, so a new install has 8
// days to run its first test; without any backup there is nothing to test.
func (s *Sentinel) checkRestoreTest(ctx context.Context) Result {
	runs, err := s.store.ListBackupRuns(ctx, recentBackupRuns)
	if err != nil {
		return skipped(CheckRestoreTest, err)
	}
	if len(runs) == 0 {
		return skipped(CheckRestoreTest, nil)
	}
	since := runs[len(runs)-1].StartedAt
	test, err := s.store.LatestSuccessfulRestoreTest(ctx)
	switch {
	case err == nil:
		since = test.StartedAt
		if test.FinishedAt != nil {
			since = *test.FinishedAt
		}
	case !errors.Is(err, store.ErrNotFound):
		return skipped(CheckRestoreTest, err)
	}
	if s.now().Sub(since) >= RestoreTestMaxAge {
		return failing(CheckRestoreTest, "No successful restore test in the last 8 days. sudo journalctl -u ponder-ops")
	}
	return ok(CheckRestoreTest)
}

func (s *Sentinel) countCheck(key, query, format string) func(context.Context) Result {
	return func(ctx context.Context) Result {
		if s.db == nil {
			return skipped(key, nil)
		}
		n, err := s.queryInt(ctx, query)
		if err != nil {
			return skipped(key, err)
		}
		if n != 0 {
			return failing(key, format, n)
		}
		return ok(key)
	}
}

func (s *Sentinel) queryInt(ctx context.Context, query string) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var n int64
	err := s.db.QueryRow(ctx, query).Scan(&n)
	return n, err
}

func (s *Sentinel) checkDegraded(ctx context.Context) Result {
	n, err := s.probes.DegradedReplies(ctx, appWindow)
	if err != nil {
		return skipped(CheckDegradedReplies, err)
	}
	if n != 0 {
		return failing(CheckDegradedReplies, "%d replies were written without memory, connectors, skills or trusted pages in the last 15 minutes. sudo journalctl -u ponder-chat --since -15min | grep 'reply degraded'", n)
	}
	return ok(CheckDegradedReplies)
}

func (s *Sentinel) checkSpend(ctx context.Context) Result {
	if s.db == nil {
		return skipped(CheckSpend, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var spent float64
	if err := s.db.QueryRow(ctx, sqlSpendToday).Scan(&spent); err != nil {
		return skipped(CheckSpend, err)
	}
	spent = math.Round(spent*100) / 100
	limit := s.cfg.Sentinel.SpendAlertUSD
	if !(spent < limit) {
		return failing(CheckSpend, "OpenRouter spend today is $%.2f (alert at $%s).", spent, strconv.FormatFloat(limit, 'f', -1, 64))
	}
	return ok(CheckSpend)
}

// checkGitHubToken flags a GitHub token that GitHub refuses (401/403/404),
// so an expired token is found before an urgent deploy. GitHub being down or
// rate limiting does not count.
func (s *Sentinel) checkGitHubToken(ctx context.Context) Result {
	if s.cfg.GitHub.Token == "" {
		return skipped(CheckGitHubToken, nil)
	}
	res, err := s.probes.GitHubToken(ctx)
	if err != nil {
		return skipped(CheckGitHubToken, err)
	}
	switch {
	case res.RateLimited:
		return skipped(CheckGitHubToken, fmt.Errorf("rate limited (HTTP %d)", res.StatusCode))
	case res.StatusCode == 401, res.StatusCode == 403, res.StatusCode == 404:
		return failing(CheckGitHubToken, "GitHub refuses the token for %s (HTTP %d): it may have expired or lost access. Set a new github.token in /etc/ponder-ops/config.toml.", s.cfg.GitHub.Repo, res.StatusCode)
	case res.StatusCode/100 == 2:
		return ok(CheckGitHubToken)
	default:
		return skipped(CheckGitHubToken, fmt.Errorf("GitHub answered HTTP %d", res.StatusCode))
	}
}
