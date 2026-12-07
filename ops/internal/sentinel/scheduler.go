package sentinel

import (
	"context"
	"fmt"
	"time"
	// The static CGO_ENABLED=0 binary carries its own time zone database, so
	// daily_summary_tz works on a machine without /usr/share/zoneinfo.
	_ "time/tzdata"
)

// LoadLocation loads tz ("" is UTC).
func LoadLocation(tz string) (*time.Location, error) {
	if tz == "" {
		return time.UTC, nil
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return nil, fmt.Errorf("sentinel: daily_summary_tz %q: %w", tz, err)
	}
	return loc, nil
}

// ParseClock parses "HH:MM".
func ParseClock(hhmm string) (hour, minute int, err error) {
	t, err := time.Parse("15:04", hhmm)
	if err != nil {
		return 0, 0, fmt.Errorf("sentinel: daily_summary_time %q: want HH:MM", hhmm)
	}
	return t.Hour(), t.Minute(), nil
}

// NextDailyRun is the first hour:minute in loc strictly after now.
func NextDailyRun(now time.Time, hour, minute int, loc *time.Location) time.Time {
	local := now.In(loc)
	next := time.Date(local.Year(), local.Month(), local.Day(), hour, minute, 0, 0, loc)
	for !next.After(now) {
		local = local.AddDate(0, 0, 1)
		next = time.Date(local.Year(), local.Month(), local.Day(), hour, minute, 0, 0, loc)
	}
	return next
}

// StartScheduler runs RunChecks every interval_seconds (the first run soon
// after start) and RunDailySummary at daily_summary_time in
// daily_summary_tz, until ctx is done. It returns at once; the channel closes
// when both loops have stopped. A bad time or zone is an error before
// anything starts.
func (s *Sentinel) StartScheduler(ctx context.Context) (<-chan struct{}, error) {
	hour, minute, err := ParseClock(s.cfg.Sentinel.DailySummaryTime)
	if err != nil {
		return nil, err
	}
	loc, err := LoadLocation(s.cfg.Sentinel.DailySummaryTZ)
	if err != nil {
		return nil, err
	}
	done := make(chan struct{})
	checksDone := make(chan struct{})
	go func() {
		defer close(checksDone)
		s.checksLoop(ctx)
	}()
	go func() {
		defer close(done)
		s.dailyLoop(ctx, hour, minute, loc)
		<-checksDone
	}()
	return done, nil
}

func (s *Sentinel) checksLoop(ctx context.Context) {
	delay := min(s.initialDelay, s.interval)
	timer := time.NewTimer(delay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if _, err := s.RunChecks(ctx); err != nil && ctx.Err() == nil {
			s.log.Error("sentinel: checks", "error", err)
		}
		timer.Reset(s.interval)
	}
}

func (s *Sentinel) dailyLoop(ctx context.Context, hour, minute int, loc *time.Location) {
	for {
		next := NextDailyRun(s.now(), hour, minute, loc)
		timer := time.NewTimer(next.Sub(s.now()))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if _, err := s.RunDailySummary(ctx); err != nil && ctx.Err() == nil {
			s.log.Error("sentinel: daily summary", "error", err)
		}
	}
}
