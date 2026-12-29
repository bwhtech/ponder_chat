import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import { endReplyTrace } from "../tracing/reply-trace.ts";
import { purgeThreadWorkflowRuns } from "./prune.ts";

/**
 * Each thread's latest workflow run: the one writing its reply now, or the last one.
 * A reloaded page follows the running one; Stop cancels it. When the reply is saved the
 * row is marked finished, not deleted, so a page that reconnects a moment late can still
 * replay the run. A cancelled run never closes its stream, so it is replayed only up to
 * what it had written. A failed run (the model kept erroring) is marked, so a page
 * that loads the thread later still offers Retry.
 *
 * A run that carries on the thread's last assistant message (after the person answered
 * an approval) keeps that message's id, and how many parts it had before the run.
 *
 * The workflow (chat.ts, steps.ts) imports the types below as types only: this module
 * runs in Node, from the steps and the routes.
 */
export type Continued = { messageId: string; baseParts: number };
export type ThreadRun = { threadId: string; runId: string; model: string; finished: boolean; cancelled: boolean; failed: boolean; continued: Continued | null };
export type RunEnd = { cancelled?: boolean; failed?: boolean; continued?: Continued | null };

const RunRow = Schema.Struct({
	thread_id: Schema.String,
	run_id: Schema.String,
	model: Schema.String,
	finished_at: Schema.NullOr(Schema.Date),
	cancelled: Schema.Boolean,
	failed: Schema.Boolean,
	message_id: Schema.NullOr(Schema.String),
	base_parts: Schema.NullOr(Schema.Number),
});

export class ThreadRuns extends Context.Service<
	ThreadRuns,
	{
		readonly migrate: Effect.Effect<void, SqlError>;
		/**
		 * Run ids are ULIDs, so they sort in the order the runs started. A row only moves to a
		 * newer run, so a run that finished before this was written is not opened again.
		 */
		readonly setActive: (threadId: string, runId: string, model: string, continued?: Continued | null) => Effect.Effect<void, SqlError>;
		/** The run writing the thread's reply now, if any. */
		readonly active: (threadId: string) => Effect.Effect<Option.Option<ThreadRun>, SqlError>;
		/** A thread's latest run, by the thread id or by the run id. */
		readonly latest: (id: string) => Effect.Effect<Option.Option<ThreadRun>, SqlError>;
		/** The runs that are not marked finished: running, or ended without saving (replies.ts, finishEndedRuns). */
		readonly unfinished: Effect.Effect<ThreadRun[], SqlError>;
		/**
		 * Marks the run finished. A run quick enough to finish before the route wrote its row
		 * writes the row itself, finished. An older run never replaces a newer one, and a
		 * deleted thread gets no row.
		 *
		 * The first time a run is marked finished, this also sends its reply's root span
		 * (server/tracing/reply-trace.ts): every way a reply ends comes through here.
		 */
		readonly finish: (threadId: string, runId: string, model: string, end?: RunEnd) => Effect.Effect<void, SqlError>;
		/**
		 * True when the thread's latest run is newer than `runId`, or is `runId` and was stopped.
		 * A run that is still starting may not have its row yet: an older run's row does not count.
		 */
		readonly superseded: (threadId: string, runId: string) => Effect.Effect<boolean, SqlError>;
		/** For a deleted thread. */
		readonly forget: (threadId: string) => Effect.Effect<void, SqlError>;
		/** Waits until the thread has no active run, notified immediately when `finish` or `forget` runs. */
		readonly awaitFinished?: (threadId: string, timeout?: number) => Effect.Effect<void, SqlError>;
		/**
		 * Runs `work` after the thread's earlier work ends, so two requests (a double submit, two
		 * tabs) never stop and start its runs at once. In this process only: one server runs at a
		 * time (becomeTheOnlyWorker in startup.ts). A Postgres lock would hold a connection from
		 * the pool while `work` needs others, and enough waiting requests would empty the pool.
		 */
		readonly withLock: <A, E, R>(threadId: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
		/** As withLock, for one person, so replies started at once each count the others (inFlight). */
		readonly withPersonLock: <A, E, R>(owner: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
		/**
		 * What the person's credits can't see yet: their replies running in other threads, and
		 * their stopped calls whose cost OpenRouter has not told. A run or a cost that never
		 * settles stops counting after a while, so it can't keep the person out.
		 */
		readonly inFlight: (owner: string, threadId: string) => Effect.Effect<number, SqlError>;
	}
>()("ponder/workflow/ThreadRuns") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists thread_runs (
				thread_id text primary key,
				run_id text not null,
				model text not null,
				started_at timestamptz not null default now()
			)`;
		yield* sql`alter table thread_runs add column if not exists finished_at timestamptz`;
		yield* sql`alter table thread_runs add column if not exists cancelled boolean not null default false`;
		yield* sql`create index if not exists thread_runs_run_id on thread_runs (run_id)`;
		yield* sql`alter table thread_runs add column if not exists message_id text`;
		yield* sql`alter table thread_runs add column if not exists base_parts integer`;
		yield* sql`alter table thread_runs add column if not exists failed boolean not null default false`;
		yield* sql`create index if not exists thread_runs_unfinished on thread_runs (thread_id) where finished_at is null`;
		yield* sql`
			create table if not exists thread_workflow_runs (
				thread_id text not null,
				run_id text primary key,
				created_at timestamptz not null default now()
			)`;
		yield* sql`create index if not exists thread_workflow_runs_thread_id on thread_workflow_runs (thread_id)`;
		const [workflowRuns] = yield* sql<{ exists: boolean }>`select to_regclass('workflow.workflow_runs') is not null as exists`;
		if (workflowRuns?.exists) {
			yield* sql`
				insert into thread_workflow_runs (thread_id, run_id, created_at)
				select tr.thread_id, tr.run_id, tr.started_at
				from thread_runs tr
				join workflow.workflow_runs w on w.id = tr.run_id
				on conflict (run_id) do nothing`;
		}
	});

	const setActive = Effect.fn("ThreadRuns.setActive")(function* (threadId: string, runId: string, model: string, continued: Continued | null = null) {
		yield* sql`
			with recorded as (
				insert into thread_workflow_runs (thread_id, run_id)
				values (${threadId}, ${runId})
				on conflict (run_id) do nothing
			)
			insert into thread_runs (thread_id, run_id, model, message_id, base_parts)
			values (${threadId}, ${runId}, ${model}, ${continued?.messageId ?? null}, ${continued?.baseParts ?? null})
			on conflict (thread_id) do update set run_id = excluded.run_id, model = excluded.model,
				message_id = excluded.message_id, base_parts = excluded.base_parts,
				started_at = now(), finished_at = null, cancelled = false, failed = false
			where excluded.run_id collate "C" > thread_runs.run_id collate "C"`;
	});

	const findRun = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: RunRow,
		execute: (id) => (id.startsWith("wrun_") ? sql`select * from thread_runs where run_id = ${id}` : sql`select * from thread_runs where thread_id = ${id}`),
	});
	const findUnfinished = SqlSchema.findAll({
		Request: Schema.Void,
		Result: RunRow,
		execute: () => sql`select * from thread_runs where finished_at is null`,
	});

	const latest = Effect.fn("ThreadRuns.latest")(function* (id: string) {
		const row = yield* findRun(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, threadRun);
	});

	const active = (threadId: string) =>
		Effect.map(
			latest(threadId),
			Option.filter((run) => !run.finished),
		);

	const unfinished = findUnfinished(undefined).pipe(
		Effect.catchTags({ SchemaError: Effect.die }),
		Effect.map((rows) => rows.map(threadRun)),
		Effect.withSpan("ThreadRuns.unfinished"),
	);

	const waiters = new Map<string, Set<Deferred.Deferred<void>>>();
	const notifyWaiters = (threadId: string) => {
		const set = waiters.get(threadId);
		if (!set) return;
		for (const deferred of set) Deferred.doneUnsafe(deferred, Exit.void);
	};

	const finish = Effect.fn("ThreadRuns.finish")(function* (threadId: string, runId: string, model: string, { cancelled = false, failed = false, continued = null }: RunEnd = {}) {
		// `returning` tells whether this marked the row: postgres.js gave the count.
		const marked = yield* sql`
			with recorded as (
				insert into thread_workflow_runs (thread_id, run_id)
				select ${threadId}, ${runId}
				where exists (select 1 from threads where id = ${threadId})
				on conflict (run_id) do nothing
			)
			insert into thread_runs (thread_id, run_id, model, message_id, base_parts, finished_at, cancelled, failed)
			select ${threadId}, ${runId}, ${model}, ${continued?.messageId ?? null}, ${continued?.baseParts ?? null}, now(), ${cancelled}, ${failed}
			where exists (select 1 from threads where id = ${threadId})
			on conflict (thread_id) do update set run_id = excluded.run_id, model = excluded.model,
				message_id = excluded.message_id, base_parts = excluded.base_parts,
				finished_at = now(), cancelled = excluded.cancelled, failed = excluded.failed
			where (thread_runs.run_id = excluded.run_id and thread_runs.finished_at is null)
				or excluded.run_id collate "C" > thread_runs.run_id collate "C"
			returning thread_id`;
		if (marked.length) {
			notifyWaiters(threadId);
			endReplyTrace({ runId, threadId, model, outcome: cancelled ? "cancelled" : failed ? "failed" : "saved", continued: Boolean(continued) });
		}
	});

	const superseded = Effect.fn("ThreadRuns.superseded")(function* (threadId: string, runId: string) {
		const run = yield* latest(threadId);
		if (Option.isNone(run)) return false;
		return run.value.runId > runId || (run.value.runId === runId && run.value.cancelled);
	});

	const forget = Effect.fn("ThreadRuns.forget")(function* (threadId: string) {
		yield* sql`
			with removed as (
				delete from thread_runs where thread_id = ${threadId}
				returning thread_id, run_id, started_at
			)
			insert into thread_workflow_runs (thread_id, run_id, created_at)
			select thread_id, run_id, started_at from removed
			on conflict (run_id) do nothing`;
		notifyWaiters(threadId);
		yield* purgeThreadWorkflowRuns(threadId).pipe(Effect.provideService(PgClient.PgClient, sql));
	});

	const awaitFinished = Effect.fn("ThreadRuns.awaitFinished")(function* (threadId: string, timeout: number = 10_000) {
		const deadline = (yield* Clock.currentTimeMillis) + timeout;
		while (true) {
			const done = yield* Effect.acquireUseRelease(
				Effect.sync(() => {
					const deferred = Deferred.makeUnsafe<void>();
					let set = waiters.get(threadId);
					if (!set) {
						set = new Set();
						waiters.set(threadId, set);
					}
					set.add(deferred);
					return deferred;
				}),
				(deferred) =>
					Effect.gen(function* () {
						// Check DB after registering the waiter so a finish in between can't be missed.
						if (Option.isNone(yield* active(threadId))) return true;
						const remaining = deadline - (yield* Clock.currentTimeMillis);
						if (remaining <= 0) return true;
						const woke = yield* Deferred.await(deferred).pipe(Effect.timeoutOption(remaining));
						return Option.isNone(woke);
					}),
				(deferred) =>
					Effect.sync(() => {
						const set = waiters.get(threadId);
						if (!set) return;
						set.delete(deferred);
						if (set.size === 0) waiters.delete(threadId);
					}),
			);
			if (done) return;
		}
	});

	const findInFlight = SqlSchema.findOne({
		Request: Schema.Struct({ owner: Schema.String, threadId: Schema.String }),
		Result: Schema.Struct({ count: Schema.Number }),
		execute: ({ owner, threadId }) => sql`
			select (
				(select count(*) from thread_runs join threads on threads.id = thread_runs.thread_id
					where threads.owner = ${owner} and thread_runs.thread_id <> ${threadId}
						and thread_runs.finished_at is null and thread_runs.started_at > now() - interval '1 hour')
				+ (select count(*) from runs
					where "user" = ${owner} and finish_reason = 'stopped' and cost_usd is null and created_at > now() - interval '2 minutes')
			)::int as count`,
	});

	const inFlight = Effect.fn("ThreadRuns.inFlight")(function* (owner: string, threadId: string) {
		const row = yield* findInFlight({ owner, threadId }).pipe(Effect.catchTags({ SchemaError: Effect.die, NoSuchElementError: Effect.die }));
		return row.count;
	});

	return ThreadRuns.of({ migrate, setActive, active, latest, unfinished, finish, superseded, forget, awaitFinished, withLock: keyedLock(), withPersonLock: keyedLock(), inFlight });
});

export const layer = Layer.effect(ThreadRuns, make);

/**
 * One lock per key with work waiting or running, gone when the last one is done. A
 * Semaphore serves its waiters in order, as the old chain of promises did.
 */
function keyedLock() {
	const locks = new Map<string, { lock: Semaphore.Semaphore; holders: number }>();
	return <A, E, R>(key: string, work: Effect.Effect<A, E, R>) =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				const entry = locks.get(key) ?? { lock: Semaphore.makeUnsafe(1), holders: 0 };
				entry.holders++;
				locks.set(key, entry);
				return entry;
			}),
			(entry) => entry.lock.withPermit(work),
			(entry) =>
				Effect.sync(() => {
					if (--entry.holders === 0) locks.delete(key);
				}),
		);
}

function threadRun(row: typeof RunRow.Type): ThreadRun {
	return {
		threadId: row.thread_id,
		runId: row.run_id,
		model: row.model,
		finished: Boolean(row.finished_at),
		cancelled: row.cancelled,
		failed: row.failed,
		continued: row.message_id ? { messageId: row.message_id, baseParts: row.base_parts ?? 0 } : null,
	};
}
