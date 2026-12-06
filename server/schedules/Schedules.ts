import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type { ScheduleNotify, ScheduleRule, ScheduleRunStatus, ScheduleView, ScheduleWeb } from "../../shared/schedules.ts";
import { isTimeZone } from "../../shared/schedules.ts";
import { decodeRows } from "../runtime/Database.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";
import { nextRunFromNow, Notify, Rule, TimeZoneName, Web } from "./rule.ts";

/**
 * Schedules: a person's saved prompt that Ponder runs at a time, or on a cadence, in their
 * own fresh chat (docs/schedules-plan.md). This module is the `schedules` and
 * `schedule_runs` tables and what Settings → Schedules does with them. Every method takes
 * the owner, and acts only on that person's schedules: another person's is not found.
 *
 * The sweep that starts the runs, and the runs' history, come later (#105, #107). They
 * read `next_run_at`, which every change here keeps right: the next run after now, in the
 * schedule's zone (rule.ts), or null while it is paused.
 */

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

/** No such schedule, or not the person's. Routes answer 404. */
export class ScheduleNotFound extends Schema.TaggedError<ScheduleNotFound>()("ScheduleNotFound", {
	scheduleId: Schema.String,
}) {
	override get message() {
		return "This schedule was not found.";
	}
}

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
	created_at: Schema.Date,
	updated_at: Schema.Date,
});
type ScheduleRow = typeof ScheduleRow.Type;
const TimeZoneRow = Schema.Struct({ timezone: Schema.NullOr(Schema.String) });

function viewOf(row: ScheduleRow): ScheduleView {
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
		/** Saves a new schedule, running from its next time. */
		readonly create: (owner: string, input: NewSchedule) => Effect.Effect<ScheduleView, InvalidSchedule | Workspaces.WorkspaceNotFound | SqlError>;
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
		/** The zone the person's browser gave first, for a new schedule's default; none before that. */
		readonly userTimezone: (owner: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** Keeps the zone as the person's, unless they have one already, or it is not an IANA zone. */
		readonly saveUserTimezone: (owner: string, timezone: string) => Effect.Effect<void, SqlError>;
	}
>()("ponder/schedules/Schedules") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const workspaces = yield* Workspaces.Workspaces;

	const migrate = Effect.gen(function* () {
		// The person's zone, from their browser, for a new schedule and the chat's tool.
		yield* sql`alter table users add column if not exists timezone text`;
		// A chat that a run opened: its schedule (kept after the schedule is deleted), and unread until opened.
		yield* sql`alter table threads add column if not exists schedule_id text`;
		yield* sql`alter table threads add column if not exists unread boolean not null default false`;
		yield* sql`create index if not exists idx_threads_schedule on threads (schedule_id) where schedule_id is not null`;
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
		yield* sql`create index if not exists idx_schedule_runs_schedule on schedule_runs (schedule_id, created_at desc)`;
		yield* sql`create index if not exists idx_schedule_runs_inflight on schedule_runs (status, created_at) where status in ('claimed', 'started')`;
	});

	/** The person's schedules, or the one with `id`, with the status of each one's latest run. */
	const select = (owner: string, id?: string) =>
		decodeRows(ScheduleRow)(sql`
			select s.id, s.title, s.prompt, s.model, s.web, s.workspace_id, s.rule, s.timezone, s.notify,
				s.include_reply_email, s.enabled, s.paused_reason, s.next_run_at, s.last_run_at,
				s.created_at, s.updated_at, latest.status as last_run_status
			from schedules s
			left join lateral (
				select status from schedule_runs r where r.schedule_id = s.id order by r.created_at desc limit 1
			) latest on true
			where s.owner = ${owner} ${id === undefined ? sql`` : sql`and s.id = ${id}`}
			order by s.created_at desc`);

	const list = Effect.fn("Schedules.list")(function* (owner: string) {
		return (yield* select(owner)).map(viewOf);
	});

	const get = Effect.fn("Schedules.get")(function* (id: string, owner: string) {
		const [row] = yield* select(owner, id);
		if (!row) return yield* new ScheduleNotFound({ scheduleId: id });
		return viewOf(row);
	});

	/** The fields, checked: a bad rule or zone says which. */
	const checked = Effect.fnUntraced(function* (input: NewSchedule) {
		const invalid = (reason: InvalidSchedule["reason"]) => () => new InvalidSchedule({ reason });
		const fields = yield* Schema.decodeUnknownEffect(Fields)({ ...input, title: input.title.trim(), prompt: input.prompt.trim() }).pipe(Effect.mapError(invalid("fields")));
		const rule = yield* Schema.decodeUnknownEffect(Rule)(input.rule).pipe(Effect.mapError(invalid("rule")));
		const timezone = yield* Schema.decodeUnknownEffect(TimeZoneName)(input.timezone).pipe(Effect.mapError(invalid("timezone")));
		return { ...input, ...fields, rule, timezone };
	});

	/** The next run from now; a one-time schedule whose time has passed can't run. */
	const nextRunOf = Effect.fnUntraced(function* (rule: ScheduleRule, timezone: string) {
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
		const schedule = yield* checked(input);
		yield* checkWorkspace(owner, schedule.workspaceId);
		const nextRunAt = yield* nextRunOf(schedule.rule, schedule.timezone);
		const id = randomUUID();
		yield* sql`
			insert into schedules (id, owner, title, prompt, model, web, workspace_id, rule, timezone, notify, include_reply_email, next_run_at)
			values (${id}, ${owner}, ${schedule.title}, ${schedule.prompt}, ${schedule.model}, ${schedule.web}, ${schedule.workspaceId},
				${sql.json(schedule.rule)}, ${schedule.timezone}, ${schedule.notify}, ${schedule.includeReplyEmail}, ${nextRunAt})`;
		return yield* get(id, owner).pipe(Effect.catchTags({ ScheduleNotFound: Effect.die }));
	});

	const update = Effect.fn("Schedules.update")(function* (id: string, owner: string, changes: ScheduleChanges) {
		yield* sql.withTransaction(
			Effect.gen(function* () {
				// Locked until the change is saved, so a run claimed at the same time (#105) waits for it.
				yield* sql`select id from schedules where id = ${id} and owner = ${owner} for update`;
				const [row] = yield* select(owner, id);
				if (!row) return yield* new ScheduleNotFound({ scheduleId: id });
				const before = viewOf(row);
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
			}),
		);
		return yield* get(id, owner);
	});

	const remove = Effect.fn("Schedules.remove")(function* (id: string, owner: string) {
		const deleted = yield* sql<{ id: string }>`delete from schedules where id = ${id} and owner = ${owner} returning id`;
		if (deleted.length === 0) return yield* new ScheduleNotFound({ scheduleId: id });
	});

	const userTimezone = Effect.fn("Schedules.userTimezone")(function* (owner: string) {
		const [row] = yield* decodeRows(TimeZoneRow)(sql`select timezone from users where id = ${owner}`);
		return Option.fromNullishOr(row?.timezone);
	});

	const saveUserTimezone = Effect.fn("Schedules.saveUserTimezone")(function* (owner: string, timezone: string) {
		if (!isTimeZone(timezone)) return;
		yield* sql`update users set timezone = ${timezone} where id = ${owner} and timezone is null`;
	});

	return Schedules.of({ migrate, list, get, create, update, remove, userTimezone, saveUserTimezone });
});

export const layer = Layer.effect(Schedules, make);
