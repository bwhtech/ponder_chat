import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

/**
 * Deletes workflow run records from `@workflow/world-postgres`'s `workflow` schema
 * (and Ponder's `thread_workflow_runs` index), in bounded batches:
 * - immediately when a chat is permanently deleted (`Replies.remove` → `ThreadRuns.forget`);
 * - on the background sweep (`sweep.ts`) for terminal runs older than `WORKFLOW_RETENTION_DAYS`,
 *   and for any orphaned `thread_workflow_runs` left if a crash cut off a delete mid-batch.
 *
 * Retention must stay above 1 day (`deploy/sentinel.sh` counts the last 24h of
 * `workflow.workflow_runs`) and long enough for a browser tab to reconnect after a reply
 * finishes. `$retention: 0` is not used because Stop and reconnect read a run's stream
 * after it ends.
 */
export const WORKFLOW_RETENTION_DAYS = 7;

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_MAX_BATCHES = 20;
const DEFAULT_WORKFLOW_SCHEMA = "workflow";
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * Every `@workflow/world-postgres` table keyed by run id, children before `workflow_runs`.
 * Checked against `information_schema.tables` before deleting so installs without the
 * `workflow` schema (or on a different world-postgres version) skip absent tables cleanly.
 */
const WORKFLOW_TABLES = [
	["workflow_stream_chunks", "run_id"],
	["workflow_events", "run_id"],
	["workflow_steps", "run_id"],
	["workflow_snapshots", "run_id"],
	["workflow_invocations", "run_id"],
	["workflow_hooks", "run_id"],
	["workflow_waits", "run_id"],
	["workflow_event_slots", "run_id"],
	["workflow_start_hook_admissions", "run_id"],
	["workflow_runs", "id"],
] as const;

type WorkflowTable = (typeof WORKFLOW_TABLES)[number];

export type PurgeOptions = {
	readonly batchSize?: number;
	/** Overridden only by tests that isolate their own workflow schema on a shared Postgres. */
	readonly workflowSchema?: string;
};

export type PruneOptions = PurgeOptions & {
	readonly retentionDays?: number;
	readonly maxBatches?: number;
};

const RunIdRow = Schema.Struct({ run_id: Schema.String });
const IdRow = Schema.Struct({ id: Schema.String });
const TableNameRow = Schema.Struct({ table_name: Schema.String });

const safeSchema = (schema: string) => {
	if (!IDENTIFIER.test(schema)) throw new Error(`Invalid workflow schema name: ${schema}`);
	return schema;
};

const existingWorkflowTables = (sql: PgClient.PgClient, schema: string) =>
	SqlSchema.findAll({
		Request: Schema.String,
		Result: TableNameRow,
		execute: (target) => sql`select table_name from information_schema.tables where table_schema = ${target}`,
	})(schema).pipe(
		Effect.catchTags({ SchemaError: Effect.die }),
		Effect.map((rows) => {
			const present = new Set(rows.map((row) => row.table_name));
			return WORKFLOW_TABLES.filter(([table]) => present.has(table));
		}),
	);

const deleteBatch = (sql: PgClient.PgClient, schema: string, tables: ReadonlyArray<WorkflowTable>, runIds: ReadonlyArray<string>) =>
	runIds.length === 0
		? Effect.void
		: sql.withTransaction(
				Effect.gen(function* () {
					const ids = sql.in(runIds);
					for (const [table, column] of tables) {
						yield* sql`delete from ${sql(schema)}.${sql(table)} where ${sql(column)} in ${ids}`;
					}
					yield* sql`delete from thread_workflow_runs where run_id in ${ids}`;
				}),
			);

/** Deletes every recorded workflow run of a deleted thread, in batches. Returns how many runs were removed. */
export const purgeThreadWorkflowRuns = Effect.fn("WorkflowPrune.purgeThread")(function* (
	threadId: string,
	options: PurgeOptions = {},
): Effect.fn.Return<number, SqlError, PgClient.PgClient> {
	const sql = yield* PgClient.PgClient;
	const schema = safeSchema(options.workflowSchema ?? DEFAULT_WORKFLOW_SCHEMA);
	const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
	const nextBatch = SqlSchema.findAll({
		Request: Schema.Void,
		Result: RunIdRow,
		execute: () => sql`select run_id from thread_workflow_runs where thread_id = ${threadId} order by run_id asc limit ${batchSize}`,
	});
	let tables: ReadonlyArray<WorkflowTable> | undefined;
	let purged = 0;
	while (true) {
		const rows = yield* nextBatch(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		if (rows.length === 0) break;
		tables ??= yield* existingWorkflowTables(sql, schema);
		const ids = rows.map((row) => row.run_id);
		yield* deleteBatch(sql, schema, tables, ids);
		purged += ids.length;
		if (rows.length < batchSize) break;
	}
	return purged;
});

/**
 * Sweep job: deletes orphaned runs of already-deleted threads and terminal workflow runs
 * older than `retentionDays` (default 7 days), in bounded batches per tick. Runs still
 * unfinished in `thread_runs` are kept so `finishEndedRuns` can save their replies first.
 */
export const pruneExpiredWorkflowRuns = (options: PruneOptions = {}): Effect.Effect<number, SqlError, PgClient.PgClient> =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		const schema = safeSchema(options.workflowSchema ?? DEFAULT_WORKFLOW_SCHEMA);
		const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
		const maxBatches = Math.max(1, options.maxBatches ?? DEFAULT_MAX_BATCHES);
		const retentionDays = Math.max(1, options.retentionDays ?? WORKFLOW_RETENTION_DAYS);
		const tables = yield* existingWorkflowTables(sql, schema);
		if (!tables.some(([table]) => table === "workflow_runs")) return 0;

		const nextOrphans = SqlSchema.findAll({
			Request: Schema.Void,
			Result: RunIdRow,
			execute: () => sql`
				select twr.run_id
				from thread_workflow_runs twr
				where not exists (select 1 from threads t where t.id = twr.thread_id)
					and not exists (select 1 from thread_runs tr where tr.thread_id = twr.thread_id)
					and not exists (
						select 1 from ${sql(schema)}.workflow_runs r
						where r.id = twr.run_id and r.status in ('pending', 'running')
					)
				order by twr.run_id asc
				limit ${batchSize}`,
		});

		let pruned = 0;
		let batches = 0;
		while (batches < maxBatches) {
			const rows = yield* nextOrphans(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }));
			if (rows.length === 0) break;
			const ids = rows.map((row) => row.run_id);
			yield* deleteBatch(sql, schema, tables, ids);
			pruned += ids.length;
			batches++;
			if (rows.length < batchSize) break;
		}

		if (batches < maxBatches) {
			const nextExpired = SqlSchema.findAll({
				Request: Schema.Void,
				Result: IdRow,
				execute: () => sql`
					select r.id
					from ${sql(schema)}.workflow_runs r
					where r.status in ('completed', 'failed', 'cancelled')
						and coalesce(r.completed_at, r.updated_at) < now() - make_interval(days => ${retentionDays})
						and not exists (
							select 1 from thread_runs tr
							where tr.run_id = r.id and tr.finished_at is null
						)
					order by coalesce(r.completed_at, r.updated_at) asc, r.id asc
					limit ${batchSize}`,
			});
			while (batches < maxBatches) {
				const rows = yield* nextExpired(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }));
				if (rows.length === 0) break;
				const ids = rows.map((row) => row.id);
				yield* deleteBatch(sql, schema, tables, ids);
				pruned += ids.length;
				batches++;
				if (rows.length < batchSize) break;
			}
		}

		if (pruned > 0) yield* Effect.logInfo(`workflow: pruned ${pruned} old or deleted run(s)`);
		return pruned;
	}).pipe(Effect.withSpan("WorkflowPrune.pruneExpired"));
