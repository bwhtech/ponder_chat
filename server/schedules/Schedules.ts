import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";
import type { ScheduleNotify, ScheduleRule, ScheduleRunStatus, ScheduleRunView, ScheduleView, ScheduleWeb } from "../../shared/schedules.ts";
import { isTimeZone } from "../../shared/schedules.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import { toCredits } from "../credits/Credits.ts";
import { decodeRows } from "../runtime/Database.ts";
import * as Settings from "../settings/Settings.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";
import { nextRun, nextRunFromNow, Notify, Rule, TimeZoneName, Web } from "./rule.ts";

/**
 * Schedules: a person's saved prompt that Ponder runs at a time, or on a cadence, in their
 * own fresh chat (docs/schedules-plan.md). This module is the `schedules` and
 * `schedule_runs` tables and what Settings → Schedules does with them. Every method takes
 * the owner, and acts only on that person's schedules: another person's is not found.
 *
 * The sweep claims the due runs here, and starts them (run.ts). It reads `next_run_at`,
 * which every change here keeps right: the next run after now, in the schedule's zone
 * (rule.ts), or null while it is paused. Each run is a row of `schedule_runs`, one per
 * time the schedule was due, so a claim made twice starts one run.
 *
 * Admins can turn Schedules off, and set the most one person may have (settings/Settings.ts):
 * `create` checks both, for Settings and the chat's tool alike; run.ts checks the switch
 * before the sweep and Run now. Making, pausing and deleting a schedule go to the admin
 * activity log (AdminEvents.ts) with the schedule's id and its owner, never its title or prompt.
 */

export { SCHEDULED_FUNCTION_ID } from "../telemetry/Runs.ts";

/** What a person sets on a schedule. The rule, the zone and the modes are checked here again: the chat's tool (#108) calls this too. */
export type NewSchedule = {
	title: string;
	prompt: string;
	model: string;
	web: ScheduleWeb;
	workspaceId: string | null;
	rule: ScheduleRule;
	timezone: string;
	notify: ScheduleNotify;
	includeReplyEmail: boolean;
};

/** A change: any of the fields, and `enabled` to pause (false) or resume (true). */
export type ScheduleChanges = Partial<NewSchedule> & { enabled?: boolean };

/**
 * A run claimed and ready to start (run.ts): what its chat needs. Its chat's id comes from
 * the run's, so a run started again after a crash finds the chat it started.
 */
export type Claim = {
	runId: string;
	scheduleId: string;
	owner: string;
	threadId: string;
	scheduledFor: Date;
	title: string;
	prompt: string;
	model: string;
	web: ScheduleWeb;
	workspaceId: string | null;
	timezone: string;
	rule: ScheduleRule;
};

/** The most due schedules one sweep claims, so a busy minute (9:00) does not start them all at once. */
export const CLAIM_LIMIT = 20;
/** A claimed run with no workflow run after this long was cut off by a crash: it starts again. */
export const STALE_CLAIM_MS = 2 * 60_000;
/** A run skipped as busy tries once more, this long after. */
export const BUSY_RETRY_MS = 5 * 60_000;

/** The chat a run opens. */
export const threadIdFor = (runId: string) => `sched-${runId}`;

/**
 * How late a run may still start: half its interval, at most an hour. Later, it is marked
 * missed, so a 7 PM digest is not sent at 3 AM after the server was down.
 */
export const graceOf = (rule: ScheduleRule) => (rule.freq === "hourly" ? 30 : 60) * 60_000;

/** No such schedule, or not the person's. Routes answer 404. */
export class ScheduleNotFound extends Schema.TaggedError<ScheduleNotFound>()("ScheduleNotFound", {
	scheduleId: Schema.String,
}) {
	override get message() {
		return "This schedule was not found.";
	}
}

/** An admin turned Schedules off (Settings.schedulesEnabled). Routes answer 403. */
export class SchedulesDisabled extends Schema.TaggedError<SchedulesDisabled>()("SchedulesDisabled", {}) {
	override get message() {
		return "Schedules are turned off by your admin.";
	}
}

/** The person has as many schedules as admins allow (Settings.maxSchedulesPerUser). Routes answer 400. */
export class ScheduleLimitReached extends Schema.TaggedError<ScheduleLimitReached>()("ScheduleLimitReached", {
	max: Schema.Number,
}) {
	override get message() {
		return `You can have at most ${this.max} Schedules. Delete one to make another.`;
	}
}

/** Why Ponder paused a schedule, as the activity log keeps it: a kind, not the words Settings shows. */
export type PauseCause = "workspace" | "model" | "account" | "timezone" | "failures";

const PROBLEMS = {
	"time-passed": "That time has passed. Pick a time in the future.",
	rule: "Check when the schedule runs.",
	timezone: "Pick a time zone from the list.",
	fields: "Check the values and try again.",
} as const;

/** A schedule that can't be saved as it is. Routes answer 400 with the message. */
export class InvalidSchedule extends Schema.TaggedError<InvalidSchedule>()("InvalidSchedule", {
	reason: Schema.Literals(["time-passed", "rule", "timezone", "fields"]),
}) {
	override get message() {
		return PROBLEMS[this.reason];
	}
}

const Fields = Schema.Struct({
	title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
	prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
	model: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
	web: Web,
	notify: Notify,
});

const RUN_STATUSES = ["claimed", "started", "done", "failed", "needs_approval", "skipped_credits", "skipped_busy", "missed"] as const satisfies ReadonlyArray<ScheduleRunStatus>;

const ScheduleRow = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	prompt: Schema.String,
	model: Schema.String,
	web: Web,
	workspace_id: Schema.NullOr(Schema.String),
	rule: Rule,
	timezone: Schema.String,
	notify: Notify,
	include_reply_email: Schema.Boolean,
	enabled: Schema.Boolean,
	paused_reason: Schema.NullOr(Schema.String),
	next_run_at: Schema.NullOr(Schema.Date),
	last_run_at: Schema.NullOr(Schema.Date),
	last_run_status: Schema.NullOr(Schema.Literals(RUN_STATUSES)),
	last_run_reconnect: Schema.NullOr(Schema.Boolean),
	run_count: Schema.Number,
	success_count: Schema.Number,
	failure_count: Schema.Number,
	needs_approval_count: Schema.Number,
	cost_usd: Schema.Number,
	created_at: Schema.Date,
	updated_at: Schema.Date,
});
const RunRow = Schema.Struct({
	id: Schema.String,
	scheduled_for: Schema.Date,
	thread_id: Schema.NullOr(Schema.String),
	status: Schema.Literals(RUN_STATUSES),
	error: Schema.NullOr(Schema.String),
	started_at: Schema.NullOr(Schema.Date),
	finished_at: Schema.NullOr(Schema.Date),
	duration_ms: Schema.NullOr(Schema.Number),
	cost_usd: Schema.NullOr(Schema.Number),
	reconnect: Schema.Boolean,
});
const FinishedRow = Schema.Struct({
	id: Schema.String,
	schedule_id: Schema.String,
	owner: Schema.String,
	thread_id: Schema.String,
	end: Schema.Literals(["finished", "failed", "cancelled", "lost"]),
	awaiting: Schema.Boolean,
	latest_message_id: Schema.NullOr(Schema.String),
});
const SettledRow = Schema.Struct({ schedule_id: Schema.String, owner: Schema.String, thread_id: Schema.String });
const NoticeRow = Schema.Struct({
	id: Schema.String,
	schedule_id: Schema.String,
	thread_id: Schema.NullOr(Schema.String),
	status: Schema.Literals(["done", "needs_approval", "failed"]),
	error: Schema.NullOr(Schema.String),
	finished_at: Schema.Date,
	title: Schema.String,
	timezone: Schema.String,
	notify: Notify,
	include_reply_email: Schema.Boolean,
	paused_reason: Schema.NullOr(Schema.String),
	email: Schema.NullOr(Schema.String),
});
const FailuresRow = Schema.Struct({ enabled: Schema.Boolean, consecutive_failures: Schema.Number });
type ScheduleRow = typeof ScheduleRow.Type;
const TimeZoneRow = Schema.Struct({ timezone: Schema.NullOr(Schema.String) });
const EmailRow = Schema.Struct({ email: Schema.String });
const DueRow = Schema.Struct({ id: Schema.String, owner: Schema.String, rule: Rule, timezone: Schema.String, next_run_at: Schema.Date });
const PendingRow = Schema.Struct({ id: Schema.String, rule: Rule, scheduled_for: Schema.Date });
const ClaimRow = Schema.Struct({
	id: Schema.String,
	schedule_id: Schema.String,
	owner: Schema.String,
	thread_id: Schema.String,
	scheduled_for: Schema.Date,
	title: Schema.String,
	prompt: Schema.String,
	model: Schema.String,
	web: Web,
	workspace_id: Schema.NullOr(Schema.String),
	timezone: Schema.String,
	rule: Rule,
});

function claimOf(row: typeof ClaimRow.Type): Claim {
	return {
		runId: row.id,
		scheduleId: row.schedule_id,
		owner: row.owner,
		threadId: row.thread_id,
		scheduledFor: row.scheduled_for,
		title: row.title,
		prompt: row.prompt,
		model: row.model,
		web: row.web,
		workspaceId: row.workspace_id,
		timezone: row.timezone,
		rule: row.rule,
	};
}

/** How a run that did not start ended. */
export type RunEnd = { status: "skipped_credits" | "skipped_busy" | "failed"; error: string };

/** Failures in a row that pause a schedule (settle). */
export const MAX_FAILURES = 3;
/** The days of runs that Settings → Schedules counts (ScheduleView.stats). */
export const STATS_DAYS = 30;
/** The most runs of history one page gives. */
export const MAX_RUNS_PAGE = 50;
/** The most finished runs one report reads; the rest wait for the next sweep. */
export const REPORT_LIMIT = 50;
/** A started run whose chat has no workflow run recorded this long after its start is reported lost. */
export const LOST_RUN_MS = 60 * 60_000;

/**
 * A run for the report (report.ts): a started run whose workflow run has ended, or a run
 * that waits for an approval (`awaiting`) whose chat has run again since, as after the
 * person approved the tool in the chat.
 */
export type FinishedRun = {
	runId: string;
	scheduleId: string;
	owner: string;
	threadId: string;
	/** How its chat's latest workflow run ended; "lost" when its chat has no workflow run recorded (deleted, or never saved). */
	end: "finished" | "failed" | "cancelled" | "lost";
	/** It was settled as needs_approval already: the report reads its turn again. */
	awaiting: boolean;
	/** The message that the chat's latest workflow run carried on (an approval answered), if any. */
	latestMessageId: string | null;
};

/** How a started run ended, as the report read it from its chat (report.ts). */
export type Outcome =
	| { status: "done" | "needs_approval" }
	| {
			status: "failed";
			error: string;
			/** A connector needs a new sign-in: Settings offers Reconnect. */
			reconnect: boolean;
			/** Why the schedule pauses, if this is its MAX_FAILURES-th failure in a row. */
			pauseReason: string;
	  };

/**
 * A run the report settled. `paused` when this run's failure paused its schedule. Its email
 * goes from notify.ts (toNotify), which marks `schedule_runs.notified_at`.
 */
export type Settled = {
	runId: string;
	scheduleId: string;
	owner: string;
	threadId: string;
	status: Outcome["status"];
	error: string | null;
	paused: boolean;
	pausedReason: string | null;
};

/** How long after its end a run's email may still go: a run older than that, as at a deploy, gets none. */
export const NOTIFY_WINDOW_MS = 60 * 60_000;

/**
 * A settled run whose email is not sent yet (notify.ts): what decides whether it gets one,
 * and what the email says. Never the prompt.
 */
export type RunToNotify = {
	runId: string;
	scheduleId: string;
	threadId: string | null;
	status: "done" | "needs_approval" | "failed";
	/** Ponder's words for why it failed (report.ts, run.ts). */
	error: string | null;
	finishedAt: Date;
	title: string;
	timezone: string;
	notify: ScheduleNotify;
	includeReplyEmail: boolean;
	/** Why Ponder paused the schedule, when this failed run is the schedule's latest and the schedule is paused for it. */
	pausedReason: string | null;
	/** The owner's email; null when their account is disabled. */
	email: string | null;
};

/** A page of a schedule's runs, newest first; `nextOffset` is null on the last page. */
export type RunsPage = { runs: ScheduleRunView[]; nextOffset: number | null };

function viewOf(row: ScheduleRow, creditsPerUsd: number): ScheduleView {
	return {
		id: row.id,
		title: row.title,
		prompt: row.prompt,
		model: row.model,
		web: row.web,
		workspaceId: row.workspace_id,
		rule: row.rule,
		timezone: row.timezone,
		notify: row.notify,
		includeReplyEmail: row.include_reply_email,
		enabled: row.enabled,
		pausedReason: row.paused_reason,
		nextRunAt: row.next_run_at?.toISOString() ?? null,
		lastRunAt: row.last_run_at?.toISOString() ?? null,
		lastRunStatus: row.last_run_status,
		needsReconnect: row.last_run_reconnect === true,
		stats: {
			runCount: row.run_count,
			successCount: row.success_count,
			failureCount: row.failure_count,
			needsApprovalCount: row.needs_approval_count,
			totalCostUsd: row.cost_usd,
			totalCredits: toCredits(row.cost_usd, creditsPerUsd),
		},
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString(),
	};
}

export class Schedules extends Context.Service<
	Schedules,
	{
		/** The tables, the columns on users and threads, and their indexes. Startup runs it after Workspaces and ThreadRuns. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** The person's schedules, newest first, each with its latest run's status. */
		readonly list: (owner: string) => Effect.Effect<ScheduleView[], SqlError>;
		readonly get: (id: string, owner: string) => Effect.Effect<ScheduleView, ScheduleNotFound | SqlError>;
		/** A page of the person's schedule's runs, newest first: at most `limit` (up to MAX_RUNS_PAGE), after the first `offset`. */
		readonly runs: (id: string, owner: string, page: { limit: number; offset: number }) => Effect.Effect<RunsPage, ScheduleNotFound | SqlError>;
		/** Saves a new schedule, running from its next time. */
		/** Refused while Schedules are off, and when the person has as many as admins allow: counted under a lock on the person, so two at once can't pass it. */
		readonly create: (
			owner: string,
			input: NewSchedule,
		) => Effect.Effect<ScheduleView, SchedulesDisabled | ScheduleLimitReached | InvalidSchedule | Workspaces.WorkspaceNotFound | SqlError>;
		/**
		 * Changes the person's schedule. A new rule or zone moves its next run. Pausing clears the
		 * next run; resuming sets a fresh one and clears why Ponder paused it, and its failures.
		 */
		readonly update: (
			id: string,
			owner: string,
			changes: ScheduleChanges,
		) => Effect.Effect<ScheduleView, ScheduleNotFound | InvalidSchedule | Workspaces.WorkspaceNotFound | SqlError>;
		/** Deletes the person's schedule and its runs. The chats it made stay, each still marked with its id. */
		readonly remove: (id: string, owner: string) => Effect.Effect<void, ScheduleNotFound | SqlError>;
		/**
		 * Claims the schedules that are due, at most CLAIM_LIMIT, in one transaction that skips
		 * rows another sweep holds: each gets a run (one per time it was due, however often it
		 * is claimed) and its next run after now. A one-time schedule then turns off. A run
		 * later than its grace (graceOf) is recorded missed, and does not start.
		 */
		readonly claimDue: Effect.Effect<Claim[], SqlError>;
		/**
		 * The claimed runs that never got a workflow run (a crash between the claim and the
		 * start), STALE_CLAIM_MS after their claim: still in their grace they start again, the
		 * others are marked missed.
		 */
		readonly claimStale: Effect.Effect<Claim[], SqlError>;
		/** The runs skipped as busy BUSY_RETRY_MS ago and still in their grace, claimed once more: one retry each. */
		readonly claimBusyRetries: Effect.Effect<Claim[], SqlError>;
		/** Run now: a run of the person's schedule, due now, whether it is paused or not. Skipped as busy, it is not retried: the person saw why. */
		readonly claimNow: (id: string, owner: string) => Effect.Effect<Claim, ScheduleNotFound | SqlError>;
		/** The claimed run has its workflow run. */
		readonly markStarted: (runId: string, workflowRunId: string) => Effect.Effect<void, SqlError>;
		/** The claimed run did not start, and why. */
		readonly markEnded: (runId: string, end: RunEnd) => Effect.Effect<void, SqlError>;
		/**
		 * The started runs whose workflow run ended, at most REPORT_LIMIT, oldest first: the
		 * ones the report reads (report.ts). A run whose chat has no workflow run recorded
		 * LOST_RUN_MS after it started is among them, lost.
		 */
		readonly finishedRuns: Effect.Effect<FinishedRun[], SqlError>;
		/**
		 * Records how the started run ended, in one transaction: its status, its duration
		 * and its cost (the charged calls of its turn: model calls, web searches, compaction),
		 * marks its chat unread, and counts its schedule's failures in a row. Done or waiting
		 * for an approval resets the count; the MAX_FAILURES-th failure pauses a schedule that
		 * runs, saying `pauseReason`. None when the run was settled already.
		 *
		 * `messageId` is the turn's reply (report.ts, scheduledTurn): a later workflow run that
		 * carries it on (an approval answered) is the run's own, any other is the person's chat.
		 *
		 * An `awaiting` run that still waits keeps its status, and is not read again until its
		 * chat runs once more. One that no longer waits gets its new status, end and cost,
		 * without an email (the person answered it in the chat) or a count of failures.
		 */
		readonly settle: (run: FinishedRun, outcome: Outcome, messageId: string | null) => Effect.Effect<Option.Option<Settled>, SqlError>;
		/**
		 * The settled runs (done, needs_approval, failed) whose email is not sent yet, that
		 * ended in the last NOTIFY_WINDOW_MS, at most REPORT_LIMIT, oldest first (notify.ts).
		 * A run that failed to start and paused its schedule (run.ts) is among them.
		 */
		readonly toNotify: Effect.Effect<RunToNotify[], SqlError>;
		/** Marks the run's email as sent (or not due); false when it was marked already, so two sweeps send one email. */
		readonly claimNotice: (runId: string) => Effect.Effect<boolean, SqlError>;
		/** The email could not be sent: the next sweep tries again, while the run is in NOTIFY_WINDOW_MS. */
		readonly releaseNotice: (runId: string) => Effect.Effect<void, SqlError>;
		/** Pauses the schedule because it can't run (its workspace, model or account is gone), saying why. */
		readonly autoPause: (id: string, reason: string, cause: PauseCause) => Effect.Effect<void, SqlError>;
		/** The zone the person's browser gave first, for a new schedule's default; none before that. */
		readonly userTimezone: (owner: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** Keeps the zone as the person's, unless they have one already, or it is not an IANA zone. */
		readonly saveUserTimezone: (owner: string, timezone: string) => Effect.Effect<void, SqlError>;
	}
>()("ponder/schedules/Schedules") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const workspaces = yield* Workspaces.Workspaces;
	const settings = yield* Settings.Settings;
	const events = yield* AdminEvents.AdminEvents;

	/**
	 * A schedule's event in the activity log, done by its owner (or by Ponder for them) and
	 * to them, so the person filter finds it. Its id and how it changed only: the title and
	 * the prompt are the person's own.
	 */
	const audit = Effect.fn("Schedules.audit")(function* (action: "schedule.created" | "schedule.paused" | "schedule.deleted", owner: string, after: Record<string, string>) {
		const [user] = yield* decodeRows(EmailRow)(sql`select email from users where id = ${owner}`);
		yield* events.record({ actor: { id: owner, email: user?.email ?? owner }, action, target: owner, after });
	});

	const migrate = Effect.gen(function* () {
		// The person's zone, from their browser, for a new schedule and the chat's tool.
		yield* sql`alter table users add column if not exists timezone text`;
		// Rows change at each run, so vacuum sooner than Postgres's default 20 % of the table.
		yield* sql`
			create table if not exists schedules (
				id text primary key,
				owner text not null references users(id) on delete cascade,
				title text not null,
				prompt text not null,
				model text not null,
				web text not null default 'off' check (web in ('off', 'search')),
				workspace_id text references workspaces(id) on delete set null,
				rule jsonb not null,
				timezone text not null,
				notify text not null default 'every_run' check (notify in ('every_run', 'failures_only', 'off')),
				include_reply_email boolean not null default false,
				enabled boolean not null default true,
				paused_reason text,
				next_run_at timestamptz,
				last_run_at timestamptz,
				consecutive_failures int not null default 0,
				created_at timestamptz not null default now(),
				updated_at timestamptz not null default now()
			) with (autovacuum_vacuum_scale_factor = 0.05)`;
		// The sweep reads only the rows due (#105).
		yield* sql`create index if not exists idx_schedules_due on schedules (next_run_at) where enabled and next_run_at is not null`;
		yield* sql`create index if not exists idx_schedules_owner on schedules (owner, created_at desc)`;
		// One row per run; the unique key makes a second claim of the same time do nothing.
		yield* sql`
			create table if not exists schedule_runs (
				id text primary key,
				schedule_id text not null references schedules(id) on delete cascade,
				scheduled_for timestamptz not null,
				thread_id text,
				run_id text,
				status text not null check (status in (
					'claimed', 'started', 'done', 'failed',
					'needs_approval', 'skipped_credits', 'skipped_busy', 'missed'
				)),
				error text,
				started_at timestamptz,
				finished_at timestamptz,
				duration_ms int,
				cost_usd double precision,
				created_at timestamptz not null default now(),
				unique (schedule_id, scheduled_for)
			) with (autovacuum_vacuum_scale_factor = 0.05)`;
		// A run skipped because the person had too many replies going gets one more try (claimBusyRetries).
		yield* sql`alter table schedule_runs add column if not exists busy_retries int not null default 0`;
		yield* sql`create index if not exists idx_schedule_runs_schedule on schedule_runs (schedule_id, created_at desc)`;
		yield* sql`create index if not exists idx_schedule_runs_inflight on schedule_runs (status, created_at) where status in ('claimed', 'started')`;
		yield* sql`create index if not exists idx_schedule_runs_busy_retries on schedule_runs (created_at, scheduled_for) where status = 'skipped_busy' and busy_retries = 0`;
		// A run that failed because a connector needs a new sign-in (report.ts), for Reconnect.
		yield* sql`alter table schedule_runs add column if not exists reconnect boolean not null default false`;
		// When the run's email was sent (#109); null until then.
		yield* sql`alter table schedule_runs add column if not exists notified_at timestamptz`;
		// The runs whose email is due (toNotify): few, and recent.
		yield* sql`
			create index if not exists idx_schedule_runs_unnotified on schedule_runs (finished_at)
			where notified_at is null and status in ('done', 'needs_approval', 'failed')`;
	});

	/**
	 * The person's schedules, or the one with `id`, with the status of each one's latest run
	 * and its runs of the last STATS_DAYS days, from what each run kept (settle): the
	 * schedule's index on schedule_runs reads them, not the model calls in `runs`.
	 */
	const select = (owner: string, id?: string) =>
		decodeRows(ScheduleRow)(sql`
			select s.id, s.title, s.prompt, s.model, s.web, s.workspace_id, s.rule, s.timezone, s.notify,
				s.include_reply_email, s.enabled, s.paused_reason, s.next_run_at, s.last_run_at,
				s.created_at, s.updated_at, latest.status as last_run_status, latest.reconnect as last_run_reconnect,
				stats.run_count, stats.success_count, stats.failure_count, stats.needs_approval_count, stats.cost_usd
			from schedules s
			left join lateral (
				select status, reconnect from schedule_runs r where r.schedule_id = s.id order by r.created_at desc limit 1
			) latest on true
			cross join lateral (
				select
					count(*) filter (where status in ('done', 'failed', 'needs_approval'))::int as run_count,
					count(*) filter (where status = 'done')::int as success_count,
					count(*) filter (where status = 'failed')::int as failure_count,
					count(*) filter (where status = 'needs_approval')::int as needs_approval_count,
					round(coalesce(sum(cost_usd), 0)::numeric, 6)::float8 as cost_usd
				from schedule_runs r
				where r.schedule_id = s.id and r.created_at > now() - make_interval(days => ${STATS_DAYS})
			) stats
			where s.owner = ${owner} ${id === undefined ? sql`` : sql`and s.id = ${id}`}
			order by s.created_at desc`);

	const creditsPerUsd = Effect.map(settings.get, (current) => current.creditsPerUsd);

	const list = Effect.fn("Schedules.list")(function* (owner: string) {
		const rate = yield* creditsPerUsd;
		return (yield* select(owner)).map((row) => viewOf(row, rate));
	});

	const get = Effect.fn("Schedules.get")(function* (id: string, owner: string) {
		const [row] = yield* select(owner, id);
		if (!row) return yield* new ScheduleNotFound({ scheduleId: id });
		return viewOf(row, yield* creditsPerUsd);
	});

	const runs = Effect.fn("Schedules.runs")(function* (id: string, owner: string, page: { limit: number; offset: number }) {
		const owned = yield* sql`select id from schedules where id = ${id} and owner = ${owner}`;
		if (!owned.length) return yield* new ScheduleNotFound({ scheduleId: id });
		const limit = Math.max(1, Math.min(MAX_RUNS_PAGE, Math.floor(page.limit)));
		const offset = Math.max(0, Math.floor(page.offset));
		// One more than the page, to know whether another follows. A chat that was deleted, or is in the trash, is not linked.
		const rows = yield* decodeRows(RunRow)(sql`
			select r.id, r.scheduled_for, t.id as thread_id, r.status, r.error, r.started_at, r.finished_at, r.duration_ms, r.cost_usd, r.reconnect
			from schedule_runs r left join threads t on t.id = r.thread_id and t.owner = ${owner} and t.deleted_at is null
			where r.schedule_id = ${id}
			order by r.scheduled_for desc, r.created_at desc
			limit ${limit + 1} offset ${offset}`);
		const rate = yield* creditsPerUsd;
		return {
			runs: rows.slice(0, limit).map((row): ScheduleRunView => ({
				id: row.id,
				scheduledFor: row.scheduled_for.toISOString(),
				threadId: row.thread_id,
				status: row.status,
				error: row.error,
				startedAt: row.started_at?.toISOString() ?? null,
				finishedAt: row.finished_at?.toISOString() ?? null,
				durationMs: row.duration_ms,
				costUsd: row.cost_usd,
				credits: row.cost_usd === null ? null : toCredits(row.cost_usd, rate),
				reconnect: row.reconnect,
			})),
			nextOffset: rows.length > limit ? offset + limit : null,
		} satisfies RunsPage;
	});

	/** The fields, checked: a bad rule or zone says which. */
	const checked = Effect.fn("Schedules.checked")(function* (input: NewSchedule) {
		const invalid = (reason: InvalidSchedule["reason"]) => () => new InvalidSchedule({ reason });
		const fields = yield* Schema.decodeUnknownEffect(Fields)({ ...input, title: input.title.trim(), prompt: input.prompt.trim() }).pipe(Effect.mapError(invalid("fields")));
		const rule = yield* Schema.decodeUnknownEffect(Rule)(input.rule).pipe(Effect.mapError(invalid("rule")));
		const timezone = yield* Schema.decodeUnknownEffect(TimeZoneName)(input.timezone).pipe(Effect.mapError(invalid("timezone")));
		return { ...input, ...fields, rule, timezone };
	});

	/** The next run from now; a one-time schedule whose time has passed can't run. */
	const nextRunOf = Effect.fn("Schedules.nextRunOf")(function* (rule: ScheduleRule, timezone: string) {
		const next = yield* nextRunFromNow(rule, timezone);
		if (Option.isNone(next)) return yield* new InvalidSchedule({ reason: "time-passed" });
		return DateTime.toDateUtc(next.value);
	});

	/** A run uses the workspace as its owner could: they must be able to ask in it. */
	const checkWorkspace = (owner: string, workspaceId: string | null) =>
		workspaceId === null
			? Effect.void
			: workspaces.check(owner, workspaceId, "ask").pipe(Effect.catchTags({ WorkspaceRefused: () => new Workspaces.WorkspaceNotFound({ workspaceId }) }));

	const create = Effect.fn("Schedules.create")(function* (owner: string, input: NewSchedule) {
		const { schedulesEnabled, maxSchedulesPerUser } = yield* settings.get;
		if (!schedulesEnabled) return yield* new SchedulesDisabled();
		const schedule = yield* checked(input);
		yield* checkWorkspace(owner, schedule.workspaceId);
		const nextRunAt = yield* nextRunOf(schedule.rule, schedule.timezone);
		const id = randomUUID();
		yield* sql.withTransaction(
			Effect.gen(function* () {
				// The person's row, locked until the insert: a second create waits, then counts this one.
				yield* sql`select id from users where id = ${owner} for update`;
				const [had] = yield* sql<{ count: number }>`select count(*)::int as count from schedules where owner = ${owner}`;
				if ((had?.count ?? 0) >= maxSchedulesPerUser) return yield* new ScheduleLimitReached({ max: maxSchedulesPerUser });
				yield* sql`
					insert into schedules (id, owner, title, prompt, model, web, workspace_id, rule, timezone, notify, include_reply_email, next_run_at)
					values (${id}, ${owner}, ${schedule.title}, ${schedule.prompt}, ${schedule.model}, ${schedule.web}, ${schedule.workspaceId},
						${sql.json(schedule.rule)}, ${schedule.timezone}, ${schedule.notify}, ${schedule.includeReplyEmail}, ${nextRunAt})`;
			}),
		);
		yield* audit("schedule.created", owner, { schedule: id });
		return yield* get(id, owner).pipe(Effect.catchTags({ ScheduleNotFound: Effect.die }));
	});

	const update = Effect.fn("Schedules.update")(function* (id: string, owner: string, changes: ScheduleChanges) {
		const paused = yield* sql.withTransaction(
			Effect.gen(function* () {
				// Locked until the change is saved, so a run claimed at the same time (#105) waits for it.
				yield* sql`select id from schedules where id = ${id} and owner = ${owner} for update`;
				const [row] = yield* select(owner, id);
				if (!row) return yield* new ScheduleNotFound({ scheduleId: id });
				const before = viewOf(row, 0);
				const { enabled = before.enabled, ...fields } = changes;
				const schedule = yield* checked({
					title: fields.title ?? before.title,
					prompt: fields.prompt ?? before.prompt,
					model: fields.model ?? before.model,
					web: fields.web ?? before.web,
					workspaceId: fields.workspaceId === undefined ? before.workspaceId : fields.workspaceId,
					rule: fields.rule ?? before.rule,
					timezone: fields.timezone ?? before.timezone,
					notify: fields.notify ?? before.notify,
					includeReplyEmail: fields.includeReplyEmail ?? before.includeReplyEmail,
				});
				if (schedule.workspaceId !== before.workspaceId) yield* checkWorkspace(owner, schedule.workspaceId);
				const resumed = enabled && !before.enabled;
				// The next run moves only when its timing changed: an edit of the prompt keeps a run that is due.
				const timing = resumed || enabled !== before.enabled || fields.rule !== undefined || fields.timezone !== undefined;
				const nextRunAt = !enabled ? null : timing ? yield* nextRunOf(schedule.rule, schedule.timezone) : row.next_run_at;
				yield* sql`
					update schedules set
						title = ${schedule.title}, prompt = ${schedule.prompt}, model = ${schedule.model}, web = ${schedule.web},
						workspace_id = ${schedule.workspaceId}, rule = ${sql.json(schedule.rule)}, timezone = ${schedule.timezone},
						notify = ${schedule.notify}, include_reply_email = ${schedule.includeReplyEmail},
						enabled = ${enabled}, next_run_at = ${nextRunAt},
						paused_reason = ${resumed ? null : before.pausedReason},
						consecutive_failures = case when ${resumed} then 0 else consecutive_failures end,
						updated_at = now()
					where id = ${id} and owner = ${owner}`;
				return before.enabled && !enabled;
			}),
		);
		if (paused) yield* audit("schedule.paused", owner, { schedule: id, by: "person" });
		return yield* get(id, owner);
	});

	const remove = Effect.fn("Schedules.remove")(function* (id: string, owner: string) {
		const deleted = yield* sql<{ id: string }>`delete from schedules where id = ${id} and owner = ${owner} returning id`;
		if (deleted.length === 0) return yield* new ScheduleNotFound({ scheduleId: id });
		yield* audit("schedule.deleted", owner, { schedule: id });
	});

	const userTimezone = Effect.fn("Schedules.userTimezone")(function* (owner: string) {
		const [row] = yield* decodeRows(TimeZoneRow)(sql`select timezone from users where id = ${owner}`);
		return Option.fromNullishOr(row?.timezone);
	});

	const saveUserTimezone = Effect.fn("Schedules.saveUserTimezone")(function* (owner: string, timezone: string) {
		if (!isTimeZone(timezone)) return;
		yield* sql`update users set timezone = ${timezone} where id = ${owner} and timezone is null`;
	});

	const claims = (runIds: ReadonlyArray<string>) =>
		runIds.length === 0
			? Effect.succeed<Claim[]>([])
			: Effect.map(
					decodeRows(ClaimRow)(sql`
						select r.id, r.schedule_id, s.owner, r.thread_id, r.scheduled_for, s.title, s.prompt, s.model, s.web,
							s.workspace_id, s.timezone, s.rule
						from schedule_runs r join schedules s on s.id = r.schedule_id
						where r.id in ${sql.in(runIds)} and r.thread_id is not null
						order by r.scheduled_for`),
					(rows) => rows.map(claimOf),
				);

	const claimDue = Effect.gen(function* () {
		const now = new Date(yield* Clock.currentTimeMillis);
		const claimed = yield* sql.withTransaction(
			Effect.gen(function* () {
				const due = yield* decodeRows(DueRow)(sql`
					select id, owner, rule, timezone, next_run_at from schedules
					where enabled and next_run_at <= ${now}
					order by next_run_at limit ${CLAIM_LIMIT}
					for update skip locked`);
				const runIds: string[] = [];
				const lostZones: { id: string; owner: string }[] = [];
				for (const row of due) {
					const next = Option.getOrNull(Option.map(nextRun(row.rule, row.timezone, DateTime.makeUnsafe(now)), DateTime.toDateUtc));
					const missed = now.getTime() - row.next_run_at.getTime() > graceOf(row.rule);
					const runId = randomUUID();
					const inserted = yield* sql`
						insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, status)
						values (${runId}, ${row.id}, ${row.next_run_at}, ${missed ? null : threadIdFor(runId)}, ${missed ? "missed" : "claimed"})
						on conflict (schedule_id, scheduled_for) do nothing
						returning id`;
					const starts = !missed && inserted.length > 0;
					// No next run: a one-time schedule, or one past its last day, is done; any other has a zone this runtime lost.
					const lost = next === null && row.rule.freq !== "once" && !row.rule.until;
					yield* sql`
						update schedules set next_run_at = ${next}, enabled = ${next !== null},
							paused_reason = ${lost ? "Its time zone is no longer known. Pick another." : sql`paused_reason`},
							last_run_at = ${starts ? now : sql`last_run_at`}
						where id = ${row.id}`;
					if (starts) runIds.push(runId);
					if (lost) lostZones.push({ id: row.id, owner: row.owner });
				}
				return { runIds, lostZones };
			}),
		);
		for (const { id, owner } of claimed.lostZones) yield* audit("schedule.paused", owner, { schedule: id, by: "ponder", reason: "timezone" });
		return yield* claims(claimed.runIds);
	}).pipe(Effect.withSpan("Schedules.claimDue"));

	/** The pending runs still in their grace at `now`, and the ones past it. */
	const byGrace = (rows: ReadonlyArray<typeof PendingRow.Type>, now: number) => {
		const late = (row: typeof PendingRow.Type) => now - row.scheduled_for.getTime() > graceOf(row.rule);
		return { inGrace: rows.filter((row) => !late(row)).map((row) => row.id), late: rows.filter(late).map((row) => row.id) };
	};

	const claimStale = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		const stale = yield* decodeRows(PendingRow)(sql`
			select r.id, s.rule, r.scheduled_for from schedule_runs r join schedules s on s.id = r.schedule_id
			where r.status = 'claimed' and r.run_id is null and r.created_at <= ${new Date(now - STALE_CLAIM_MS)}`);
		const { inGrace, late } = byGrace(stale, now);
		if (late.length) yield* sql`update schedule_runs set status = 'missed' where id in ${sql.in(late)} and status = 'claimed'`;
		return yield* claims(inGrace);
	}).pipe(Effect.withSpan("Schedules.claimStale"));

	const claimBusyRetries = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		// The longest grace is an hour: older runs can't start, and are not read.
		const busy = yield* decodeRows(PendingRow)(sql`
			select r.id, s.rule, r.scheduled_for from schedule_runs r join schedules s on s.id = r.schedule_id
			where r.status = 'skipped_busy' and r.busy_retries = 0 and r.thread_id is not null
				and r.created_at <= ${new Date(now - BUSY_RETRY_MS)} and r.scheduled_for >= ${new Date(now - 60 * 60_000)}`);
		const { inGrace } = byGrace(busy, now);
		if (!inGrace.length) return [];
		// Claimed by this update only: a second sweep at once finds none to retry.
		const retried = yield* sql<{ id: string }>`
			update schedule_runs set status = 'claimed', busy_retries = busy_retries + 1, error = null
			where id in ${sql.in(inGrace)} and status = 'skipped_busy' and busy_retries = 0
			returning id`;
		return yield* claims(retried.map((row) => row.id));
	}).pipe(Effect.withSpan("Schedules.claimBusyRetries"));

	const claimNow = Effect.fn("Schedules.claimNow")(function* (id: string, owner: string) {
		const now = new Date(yield* Clock.currentTimeMillis);
		const runId = randomUUID();
		const inserted = yield* sql`
			insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, status, busy_retries)
			select ${runId}, id, ${now}, ${threadIdFor(runId)}, 'claimed', 1 from schedules where id = ${id} and owner = ${owner}
			returning id`;
		if (!inserted.length) return yield* new ScheduleNotFound({ scheduleId: id });
		yield* sql`update schedules set last_run_at = ${now} where id = ${id}`;
		const [claim] = yield* claims([runId]);
		return claim ?? (yield* new ScheduleNotFound({ scheduleId: id }));
	});

	const markStarted = Effect.fn("Schedules.markStarted")(function* (runId: string, workflowRunId: string) {
		yield* sql`update schedule_runs set status = 'started', run_id = ${workflowRunId}, started_at = now(), error = null where id = ${runId}`;
	});

	const markEnded = Effect.fn("Schedules.markEnded")(function* (runId: string, end: RunEnd) {
		yield* sql`
			update schedule_runs set status = ${end.status}, error = ${end.error},
				finished_at = ${end.status === "failed" ? sql`now()` : sql`finished_at`}
			where id = ${runId}`;
	});

	const finishedRuns = Effect.gen(function* () {
		const rows = yield* decodeRows(FinishedRow)(sql`
			select r.id, r.schedule_id, s.owner, r.thread_id, r.status = 'needs_approval' as awaiting, tr.message_id as latest_message_id,
				case
					when tr.thread_id is null then 'lost'
					-- A newer run in the chat (the person carried on in it) means this one ended; how, its chat says.
					when r.status = 'started' and tr.run_id <> r.run_id then 'finished'
					when tr.failed then 'failed'
					when tr.cancelled then 'cancelled'
					else 'finished'
				end as end
			from schedule_runs r
			join schedules s on s.id = r.schedule_id
			left join thread_runs tr on tr.thread_id = r.thread_id
			where r.thread_id is not null and (
				(r.status = 'started' and (tr.finished_at is not null or tr.run_id <> r.run_id
					or (tr.thread_id is null and r.started_at <= now() - make_interval(secs => ${LOST_RUN_MS / 1000}))))
				-- Waits for an approval, and its chat ran again since: the person may have answered it.
				or (r.status = 'needs_approval' and tr.run_id <> r.run_id and tr.finished_at is not null))
			order by r.created_at limit ${REPORT_LIMIT}`);
		return rows.map((row): FinishedRun => ({
			runId: row.id,
			scheduleId: row.schedule_id,
			owner: row.owner,
			threadId: row.thread_id,
			end: row.end,
			awaiting: row.awaiting,
			latestMessageId: row.latest_message_id,
		}));
	}).pipe(Effect.withSpan("Schedules.finishedRuns"));

	/**
	 * The cost of the run's turn: the charged calls of its chat (`r`), but when the chat's
	 * latest workflow run (`tr`) is a later turn of the person's own, only the calls before
	 * that turn began. `laterTurn` says which (settle).
	 */
	const turnCost = (laterTurn: Statement.Fragment) =>
		sql`(select round(coalesce(sum(c.cost_usd), 0), 6)::float8 from charged_runs c
			where c.thread_id = r.thread_id and (${laterTurn} is not true or c.created_at < tr.started_at))`;

	/**
	 * A run that waited for an approval, whose chat ran again (settle). While its turn still
	 * waits, it keeps its status, and moves to the chat's latest run, so it is read again
	 * only after the next. Else it takes its new status, the end of its turn and the cost of
	 * it all, approval included. Its email went already, or is not sent now: the person
	 * answered it in the chat. It does not count towards the schedule's failures in a row.
	 */
	const resolveAwaiting = (run: FinishedRun, outcome: Outcome, turnEnd: Statement.Fragment, laterTurn: Statement.Fragment) =>
		Effect.gen(function* () {
			if (outcome.status === "needs_approval") {
				yield* sql`
					update schedule_runs r set run_id = tr.run_id from thread_runs tr
					where r.id = ${run.runId} and tr.thread_id = r.thread_id and r.status = 'needs_approval'`;
				return Option.none<Settled>();
			}
			const failed = outcome.status === "failed";
			const error = failed ? outcome.error : null;
			const [row] = yield* decodeRows(SettledRow)(sql`
				update schedule_runs r set status = ${outcome.status}, error = ${error}, reconnect = ${failed && outcome.reconnect},
					run_id = tr.run_id, finished_at = ${turnEnd},
					duration_ms = greatest(0, round(extract(epoch from ${turnEnd} - coalesce(r.started_at, r.created_at)) * 1000))::int,
					cost_usd = ${turnCost(laterTurn)},
					notified_at = coalesce(r.notified_at, now())
				from schedules s, thread_runs tr
				where r.id = ${run.runId} and s.id = r.schedule_id and tr.thread_id = r.thread_id
					and r.status = 'needs_approval' and tr.run_id <> r.run_id and tr.finished_at is not null
				returning r.schedule_id, s.owner, r.thread_id`);
			if (!row) return Option.none<Settled>();
			return Option.some<Settled>({
				runId: run.runId,
				scheduleId: row.schedule_id,
				owner: row.owner,
				threadId: row.thread_id,
				status: outcome.status,
				error,
				paused: false,
				pausedReason: null,
			});
		});

	const settle = Effect.fn("Schedules.settle")(function* (run: FinishedRun, outcome: Outcome, messageId: string | null) {
		const failed = outcome.status === "failed";
		const error = failed ? outcome.error : null;
		// When its own workflow run finished; a run that is lost, or that a newer one replaced, ends now.
		const ended = sql`case when tr.run_id = r.run_id then tr.finished_at end`;
		// The chat's latest workflow run is a later turn of the person's own: not the run, and
		// not one that carries on its reply (an approval answered). Its calls are not the run's.
		const laterTurn = sql`(tr.run_id <> r.run_id and tr.message_id is distinct from ${messageId})`;
		// The end of the run's turn: when the run, or the one that carried on its reply, finished; else by the later turn's start.
		const turnEnd = sql`case when ${laterTurn} then tr.started_at else tr.finished_at end`;
		if (run.awaiting) return yield* resolveAwaiting(run, outcome, turnEnd, laterTurn);
		return yield* sql.withTransaction(
			Effect.gen(function* () {
				// Only a run still started: a second report of it changes nothing.
				const [row] = yield* decodeRows(SettledRow)(sql`
					update schedule_runs r set status = ${outcome.status}, error = ${error}, reconnect = ${failed && outcome.reconnect},
						finished_at = coalesce(${ended}, now()),
						duration_ms = greatest(0, round(extract(epoch from coalesce(${ended}, now()) - coalesce(r.started_at, r.created_at)) * 1000))::int,
						cost_usd = ${turnCost(laterTurn)}
					from schedules s, schedule_runs me left join thread_runs tr on tr.thread_id = me.thread_id
					where r.id = ${run.runId} and me.id = r.id and s.id = r.schedule_id and r.status = 'started'
					returning r.schedule_id, s.owner, r.thread_id`);
				if (!row) return Option.none<Settled>();
				yield* sql`update threads set unread = true where id = ${row.thread_id}`;
				const [before] = yield* decodeRows(FailuresRow)(sql`select enabled, consecutive_failures from schedules where id = ${row.schedule_id} for update`);
				const count = failed ? (before?.consecutive_failures ?? 0) + 1 : 0;
				// Only a schedule that runs is paused: one the person paused stays as they left it.
				const pausedReason = failed && before?.enabled && count >= MAX_FAILURES ? outcome.pauseReason : null;
				yield* sql`
					update schedules set consecutive_failures = ${count}, updated_at = now()
						${pausedReason === null ? sql`` : sql`, enabled = false, paused_reason = ${pausedReason}, next_run_at = null`}
					where id = ${row.schedule_id}`;
				const paused = pausedReason !== null;
				if (paused) yield* audit("schedule.paused", row.owner, { schedule: row.schedule_id, by: "ponder", reason: "failures" });
				return Option.some<Settled>({
					runId: run.runId,
					scheduleId: row.schedule_id,
					owner: row.owner,
					threadId: row.thread_id,
					status: outcome.status,
					error,
					paused,
					pausedReason,
				});
			}),
		);
	});

	const toNotify = Effect.gen(function* () {
		const rows = yield* decodeRows(NoticeRow)(sql`
			select r.id, r.schedule_id, r.thread_id, r.status, r.error, r.finished_at, s.title, s.timezone, s.notify, s.include_reply_email,
				-- Paused for this run: it failed, it is the schedule's latest, and Ponder paused the schedule.
				case when r.status = 'failed' and not s.enabled and not exists (
					select 1 from schedule_runs n where n.schedule_id = r.schedule_id and n.created_at > r.created_at
						and n.status in ('done', 'needs_approval', 'failed')
				) then s.paused_reason end as paused_reason,
				case when u.banned is not true then u.email end as email
			from schedule_runs r
			join schedules s on s.id = r.schedule_id
			left join users u on u.id = s.owner
			where r.notified_at is null and r.status in ('done', 'needs_approval', 'failed')
				and r.finished_at >= now() - make_interval(secs => ${NOTIFY_WINDOW_MS / 1000})
			order by r.finished_at limit ${REPORT_LIMIT}`);
		return rows.map((row): RunToNotify => ({
			runId: row.id,
			scheduleId: row.schedule_id,
			threadId: row.thread_id,
			status: row.status,
			error: row.error,
			finishedAt: row.finished_at,
			title: row.title,
			timezone: row.timezone,
			notify: row.notify,
			includeReplyEmail: row.include_reply_email,
			pausedReason: row.paused_reason,
			email: row.email,
		}));
	}).pipe(Effect.withSpan("Schedules.toNotify"));

	const claimNotice = Effect.fn("Schedules.claimNotice")(function* (runId: string) {
		const claimed = yield* sql`update schedule_runs set notified_at = now() where id = ${runId} and notified_at is null returning id`;
		return claimed.length > 0;
	});

	const releaseNotice = Effect.fn("Schedules.releaseNotice")(function* (runId: string) {
		yield* sql`update schedule_runs set notified_at = null where id = ${runId}`;
	});

	const autoPause = Effect.fn("Schedules.autoPause")(function* (id: string, reason: string, cause: PauseCause) {
		const paused = yield* sql<{ owner: string }>`
			update schedules set enabled = false, paused_reason = ${reason}, next_run_at = null, updated_at = now() where id = ${id}
			returning owner`;
		for (const { owner } of paused) yield* audit("schedule.paused", owner, { schedule: id, by: "ponder", reason: cause });
	});

	return Schedules.of({
		migrate,
		list,
		get,
		runs,
		create,
		update,
		remove,
		claimDue,
		claimStale,
		claimBusyRetries,
		claimNow,
		markStarted,
		markEnded,
		finishedRuns,
		settle,
		toNotify,
		claimNotice,
		releaseNotice,
		autoPause,
		userTimezone,
		saveUserTimezone,
	});
});

export const layer = Layer.effect(Schedules, make);
