package sentinel

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// The daily summary's queries, word for word from sentinel.sh --daily.
const (
	// Model calls that finished: charged_runs leaves out the attempts a crash or an error cut short, and this leaves out those Stop cut short. COST below keeps them all, as OpenRouter billed them.
	sqlDailyUsers   = `select count(distinct "user") from runs where created_at > now() - interval '1 day' and function_id = 'chat'`
	sqlDailyCalls   = `select count(*) from charged_runs where created_at > now() - interval '1 day' and function_id = 'chat' and finish_reason <> 'stopped'`
	sqlDailyReplies = `select count(*) from workflow.workflow_runs where created_at > now() - interval '1 day'`
	sqlDailyFailed  = `select count(*) from workflow.workflow_runs where created_at > now() - interval '1 day' and status = 'failed'`
	sqlDailyCost    = `select to_char(coalesce(sum(cost_usd), 0), 'FM990.00') from runs where created_at > now() - interval '1 day'`
	sqlDailyTop     = `select string_agg(format('%s $%s', coalesce(u.email, r."user"), to_char(r.cost, 'FM990.000')), ', ') from (select "user", sum(cost_usd) cost from runs where created_at > now() - interval '1 day' group by 1 order by 2 desc nulls last limit 3) r left join users u on u.id = r."user"`
	// The limits are in the app's tables (server/settings/Settings.ts, server/credits/Credits.ts): the default, each person's own, and today's extra credits.
	// charged_runs (server/telemetry/Runs.ts) holds the rule for what costs credits.
	sqlDailyOutOfCredits = `with s as (select default_daily_credits, credits_per_usd from settings where id = 1),
		spent as (select "user", sum(cost_usd) * (select credits_per_usd from s) credits from charged_runs
			where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc' group by 1),
		extra as (select user_id, sum(credits) credits from credit_grants where day = (now() at time zone 'utc')::date group by 1)
		select count(*) from spent left join credit_limits l on l.user_id = spent."user" left join extra e on e.user_id = spent."user"
		where spent.credits >= coalesce(l.daily_credits, (select default_daily_credits from s)) + coalesce(e.credits, 0)`
	sqlDailyRequests = `select count(*) from credit_requests where status = 'pending'`
	sqlDailyInvited  = `select count(*) from allowed_emails`
	sqlDailySignedUp = `select count(*) from users`
)

// DailySummary holds the summary's values as text, the way psql -At printed
// them: "" for NULL, "?" when a query failed.
type DailySummary struct {
	Users, Replies, Failed, Calls, Cost, Top  string
	OutOfCredits, Requests, Invited, SignedUp string
	Disk, Backup, Restore                     string
}

// Text is sentinel.sh's summary message.
func (d DailySummary) Text() string {
	top := d.Top
	if top == "" {
		top = "none"
	}
	requests := d.Requests
	if requests == "" {
		requests = "0"
	}
	return fmt.Sprintf("Last 24 hours: %s people, %s replies (%s failed), %s model calls, $%s on OpenRouter.\n"+
		"Top: %s\n"+
		"Out of credits today: %s. Requests for more credits waiting: %s. Invited: %s, signed up: %s.\n"+
		"Disk %s. Last backup %s, last restore test %s.",
		d.Users, d.Replies, d.Failed, d.Calls, d.Cost,
		top,
		d.OutOfCredits, requests, d.Invited, d.SignedUp,
		d.Disk, d.Backup, d.Restore)
}

// CheckDailySummary is the sentinel_events check key of the daily summary.
const CheckDailySummary = "daily-summary"

// CollectDailySummary reads every value of the summary.
func (s *Sentinel) CollectDailySummary(ctx context.Context) DailySummary {
	q := func(query string) string { return s.queryText(ctx, query) }
	d := DailySummary{
		Users:        q(sqlDailyUsers),
		Calls:        q(sqlDailyCalls),
		Replies:      q(sqlDailyReplies),
		Failed:       q(sqlDailyFailed),
		Cost:         q(sqlDailyCost),
		Top:          q(sqlDailyTop),
		OutOfCredits: q(sqlDailyOutOfCredits),
		Requests:     q(sqlDailyRequests),
		Invited:      q(sqlDailyInvited),
		SignedUp:     q(sqlDailySignedUp),
		Disk:         "?",
	}
	if disk, err := s.probes.Disk(); err == nil {
		d.Disk = strconv.Itoa(disk.DFPercent()) + "%"
	}
	d.Backup = s.lastBackupText(ctx)
	d.Restore = s.lastRestoreText(ctx)
	return d
}

// RunDailySummary sends the summary at low priority and records it.
func (s *Sentinel) RunDailySummary(ctx context.Context) (string, error) {
	text := s.CollectDailySummary(ctx).Text()
	title := fmt.Sprintf("Ponder Chat: daily summary (%s)", s.name)
	s.send(ctx, title, text, PriorityLow)
	return text, s.record(ctx, CheckDailySummary, store.EventDailySummary, text)
}

// queryText runs a one-value query and prints the value like psql -At.
func (s *Sentinel) queryText(ctx context.Context, query string) string {
	if s.db == nil {
		return "?"
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var v any
	if err := s.db.QueryRow(ctx, query).Scan(&v); err != nil {
		s.log.Warn("sentinel: daily summary query failed", "error", err)
		return "?"
	}
	switch v := v.(type) {
	case nil:
		return ""
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	case int32:
		return strconv.FormatInt(int64(v), 10)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	default:
		return fmt.Sprint(v)
	}
}

const summaryTimeLayout = "2006-01-02T15:04:05Z"

func (s *Sentinel) lastBackupText(ctx context.Context) string {
	runs, err := s.store.ListBackupRuns(ctx, recentBackupRuns)
	if err != nil {
		return "?"
	}
	for _, run := range runs {
		if run.Status != store.StatusOK {
			continue
		}
		when := backupTime(run).UTC().Format(summaryTimeLayout)
		switch {
		case !s.s3Configured():
			return when + " (local only)"
		case len(run.S3Keys) > 0:
			return when + " (on S3)"
		default:
			return when + " (not on S3)"
		}
	}
	return "never"
}

func (s *Sentinel) lastRestoreText(ctx context.Context) string {
	test, err := s.store.LatestSuccessfulRestoreTest(ctx)
	switch {
	case errors.Is(err, store.ErrNotFound):
		return "never"
	case err != nil:
		return "?"
	}
	when := test.StartedAt
	if test.FinishedAt != nil {
		when = *test.FinishedAt
	}
	return when.UTC().Format(summaryTimeLayout)
}
