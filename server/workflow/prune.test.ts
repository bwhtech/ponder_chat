/**
 * Workflow store cleanup (prune.ts) on real Postgres (TEST_DATABASE_URL):
 * - batch deletion of every run of a deleted thread across all world-postgres tables;
 * - sweep pruning of expired terminal runs while keeping recent, active, and unsaved runs;
 * - crash recovery for orphaned thread_workflow_runs;
 * - graceful handling when the workflow schema is absent or has a subset of tables.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import { pruneExpiredWorkflowRuns, purgeThreadWorkflowRuns } from "./prune.ts";
import * as ThreadRuns from "./runs.ts";

const base = process.env.TEST_DATABASE_URL;
const tag = Math.random().toString(36).slice(2, 10);
const appSchema = `test_prune_${tag}`;
const wfSchema = `test_wf_${tag}`;
const partialWfSchema = `test_wf_part_${tag}`;
const url = base ? `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${appSchema}`)}` : "";
const database = Database.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({ DATABASE_URL: url })));
const dbLayer = ThreadRuns.layer.pipe(Layer.provideMerge(database));

const runId = (name: string) => `wrun_01${tag.toUpperCase()}${name}`;

const createWorkflowSchema = (schema: string) =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		yield* sql.unsafe(`create schema if not exists ${schema}`);
		yield* sql.unsafe(
			`create table ${schema}.workflow_runs (id varchar primary key, status varchar not null, updated_at timestamptz not null default now(), completed_at timestamptz)`,
		);
		yield* sql.unsafe(`create table ${schema}.workflow_steps (step_id varchar primary key, run_id varchar not null)`);
		yield* sql.unsafe(`create table ${schema}.workflow_events (run_id varchar not null, id varchar not null, primary key (run_id, id))`);
		yield* sql.unsafe(`create table ${schema}.workflow_stream_chunks (stream_id varchar not null, id varchar not null, run_id varchar, primary key (stream_id, id))`);
		yield* sql.unsafe(`create table ${schema}.workflow_snapshots (run_id varchar primary key, data bytea not null)`);
		yield* sql.unsafe(`create table ${schema}.workflow_invocations (run_id varchar not null, request_id varchar not null, primary key (run_id, request_id))`);
		yield* sql.unsafe(`create table ${schema}.workflow_hooks (hook_id varchar primary key, run_id varchar not null)`);
		yield* sql.unsafe(`create table ${schema}.workflow_waits (wait_id varchar primary key, run_id varchar not null)`);
		yield* sql.unsafe(`create table ${schema}.workflow_event_slots (run_id varchar primary key)`);
		yield* sql.unsafe(`create table ${schema}.workflow_start_hook_admissions (run_id varchar primary key)`);
	});

const seedWorkflowRun = (schema: string, id: string, status: string, completedAgeDays: number | null, updatedAgeDays = completedAgeDays ?? 0) =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		yield* sql`
			insert into ${sql(schema)}.workflow_runs (id, status, updated_at, completed_at)
			values (
				${id},
				${status},
				now() - make_interval(days => ${updatedAgeDays}),
				${completedAgeDays === null ? null : sql`now() - make_interval(days => ${completedAgeDays})`}
			)`;
		yield* sql`insert into ${sql(schema)}.workflow_steps (step_id, run_id) values (${`step_${id}`}, ${id})`;
		yield* sql`insert into ${sql(schema)}.workflow_events (run_id, id) values (${id}, ${`evnt_${id}`})`;
		yield* sql`insert into ${sql(schema)}.workflow_stream_chunks (stream_id, id, run_id) values (${`strm_${id}`}, ${`chnk_${id}`}, ${id})`;
		yield* sql`insert into ${sql(schema)}.workflow_snapshots (run_id, data) values (${id}, ${new Uint8Array([1, 2, 3])})`;
		yield* sql`insert into ${sql(schema)}.workflow_invocations (run_id, request_id) values (${id}, ${`req_${id}`})`;
		yield* sql`insert into ${sql(schema)}.workflow_hooks (hook_id, run_id) values (${`hook_${id}`}, ${id})`;
		yield* sql`insert into ${sql(schema)}.workflow_waits (wait_id, run_id) values (${`wait_${id}`}, ${id})`;
		yield* sql`insert into ${sql(schema)}.workflow_event_slots (run_id) values (${id})`;
		yield* sql`insert into ${sql(schema)}.workflow_start_hook_admissions (run_id) values (${id})`;
	});

const countAcrossWorkflowTables = (schema: string, id: string) =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		const tables: ReadonlyArray<[string, string]> = [
			["workflow_runs", "id"],
			["workflow_steps", "run_id"],
			["workflow_events", "run_id"],
			["workflow_stream_chunks", "run_id"],
			["workflow_snapshots", "run_id"],
			["workflow_invocations", "run_id"],
			["workflow_hooks", "run_id"],
			["workflow_waits", "run_id"],
			["workflow_event_slots", "run_id"],
			["workflow_start_hook_admissions", "run_id"],
		];
		let total = 0;
		for (const [table, column] of tables) {
			const [row] = yield* sql<{ count: number }>`select count(*)::int as count from ${sql(schema)}.${sql(table)} where ${sql(column)} = ${id}`;
			total += row?.count ?? 0;
		}
		return total;
	});

describe.skipIf(!base)("workflow store pruning on Postgres", () => {
	afterAll(() =>
		Effect.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`drop schema if exists ${appSchema} cascade`);
				yield* sql.unsafe(`drop schema if exists ${wfSchema} cascade`);
				yield* sql.unsafe(`drop schema if exists ${partialWfSchema} cascade`);
			}).pipe(Effect.provide(database)),
		),
	);

	it.layer(dbLayer, { excludeTestServices: true })((it) => {
		it.effect("sets up app and isolated workflow schemas", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`create schema if not exists ${appSchema}`);
				yield* sql`create table threads (id text primary key, owner text not null)`;
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
				yield* createWorkflowSchema(wfSchema);
			}),
		);

		it.effect("purges every run of a deleted thread in batches across all workflow tables, leaving other threads intact", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const runs = yield* ThreadRuns.ThreadRuns;
				const deletedThread = `t-del-${tag}`;
				const keptThread = `t-keep-${tag}`;
				yield* sql`insert into threads (id, owner) values (${deletedThread}, 'u1'), (${keptThread}, 'u1')`;

				const deletedIds = [runId("D01"), runId("D02"), runId("D03"), runId("D04"), runId("D05")];
				const keptId = runId("K01");
				for (const id of deletedIds) {
					yield* runs.setActive(deletedThread, id, "test/model");
					yield* runs.finish(deletedThread, id, "test/model");
					yield* seedWorkflowRun(wfSchema, id, "completed", 0);
				}
				yield* runs.setActive(keptThread, keptId, "test/model");
				yield* runs.finish(keptThread, keptId, "test/model");
				yield* seedWorkflowRun(wfSchema, keptId, "completed", 0);

				const purged = yield* purgeThreadWorkflowRuns(deletedThread, { batchSize: 2, workflowSchema: wfSchema });
				assert.strictEqual(purged, deletedIds.length);
				for (const id of deletedIds) {
					assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, id), 0);
				}
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where thread_id = ${deletedThread}`, 0);
				assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, keptId), 10);
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where thread_id = ${keptThread}`, 1);
			}),
		);

		it.effect("prunes expired terminal runs in bounded batches while keeping recent, active, and unsaved runs", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const runs = yield* ThreadRuns.ThreadRuns;
				const threadId = `t-sweep-${tag}`;
				yield* sql`insert into threads (id, owner) values (${threadId}, 'u1')`;

				const oldCompleted = runId("S01");
				const oldFailed = runId("S02");
				const oldCancelledNoCompletedAt = runId("S03");
				const recentCompleted = runId("S04");
				const oldStillRunning = runId("S05");
				const oldPending = runId("S06");
				const oldUnsaved = runId("S07");

				yield* seedWorkflowRun(wfSchema, oldCompleted, "completed", 10);
				yield* seedWorkflowRun(wfSchema, oldFailed, "failed", 8);
				yield* seedWorkflowRun(wfSchema, oldCancelledNoCompletedAt, "cancelled", null, 9);
				yield* seedWorkflowRun(wfSchema, recentCompleted, "completed", 2);
				yield* seedWorkflowRun(wfSchema, oldStillRunning, "running", null, 10);
				yield* seedWorkflowRun(wfSchema, oldPending, "pending", null, 10);
				yield* seedWorkflowRun(wfSchema, oldUnsaved, "failed", 10);

				// Record oldCompleted in thread_runs as finished (failed) to verify thread_runs is preserved for UI Retry.
				yield* runs.setActive(threadId, oldCompleted, "test/model");
				yield* runs.finish(threadId, oldCompleted, "test/model", { failed: true });
				// Record oldUnsaved as still unfinished in thread_runs so finishEndedRuns can save it first.
				const unsavedThread = `t-unsaved-${tag}`;
				yield* sql`insert into threads (id, owner) values (${unsavedThread}, 'u1')`;
				yield* runs.setActive(unsavedThread, oldUnsaved, "test/model");

				// First tick capped to 1 batch of 2: prunes 2 of the 3 expired runs.
				const first = yield* pruneExpiredWorkflowRuns({ retentionDays: 7, batchSize: 2, maxBatches: 1, workflowSchema: wfSchema });
				assert.strictEqual(first, 2);

				// Second tick drains the remaining expired run.
				const second = yield* pruneExpiredWorkflowRuns({ retentionDays: 7, batchSize: 2, maxBatches: 5, workflowSchema: wfSchema });
				assert.strictEqual(second, 1);

				for (const id of [oldCompleted, oldFailed, oldCancelledNoCompletedAt]) {
					assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, id), 0);
				}
				for (const id of [recentCompleted, oldStillRunning, oldPending, oldUnsaved]) {
					assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, id), 10);
				}
				// thread_runs keeps the finished row (so thread-cache still knows failed=true).
				assert.lengthOf(yield* sql`select 1 from thread_runs where thread_id = ${threadId}`, 1);
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where run_id = ${oldCompleted}`, 0);
			}),
		);

		it.effect("recovers orphaned thread_workflow_runs from deleted threads without touching still-running runs", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const orphanedDone = runId("O01");
				const orphanedRunning = runId("O02");
				yield* sql`insert into thread_workflow_runs (thread_id, run_id) values (${`t-gone-${tag}`}, ${orphanedDone}), (${`t-gone-${tag}`}, ${orphanedRunning})`;
				yield* seedWorkflowRun(wfSchema, orphanedDone, "cancelled", 0);
				yield* seedWorkflowRun(wfSchema, orphanedRunning, "running", null, 0);

				const pruned = yield* pruneExpiredWorkflowRuns({ retentionDays: 7, workflowSchema: wfSchema });
				assert.strictEqual(pruned, 1);
				assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, orphanedDone), 0);
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where run_id = ${orphanedDone}`, 0);
				assert.strictEqual(yield* countAcrossWorkflowTables(wfSchema, orphanedRunning), 10);
				yield* sql`delete from thread_workflow_runs where run_id = ${orphanedRunning}`;
			}),
		);

		it.effect("skips absent workflow schema and handles a partial workflow schema cleanly", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const missingRun = runId("M01");
				yield* sql`insert into thread_workflow_runs (thread_id, run_id) values (${`t-missing-${tag}`}, ${missingRun})`;
				assert.strictEqual(yield* purgeThreadWorkflowRuns(`t-missing-${tag}`, { workflowSchema: `no_such_schema_${tag}` }), 1);
				assert.strictEqual(yield* pruneExpiredWorkflowRuns({ workflowSchema: `no_such_schema_${tag}` }), 0);

				// Partial workflow schema (only workflow_runs and workflow_steps).
				yield* sql.unsafe(`create schema if not exists ${partialWfSchema}`);
				yield* sql.unsafe(
					`create table ${partialWfSchema}.workflow_runs (id varchar primary key, status varchar not null, updated_at timestamptz not null default now(), completed_at timestamptz)`,
				);
				yield* sql.unsafe(`create table ${partialWfSchema}.workflow_steps (step_id varchar primary key, run_id varchar not null)`);
				const partialRun = runId("P01");
				yield* sql`insert into ${sql(partialWfSchema)}.workflow_runs (id, status, updated_at, completed_at) values (${partialRun}, 'completed', now() - interval '10 days', now() - interval '10 days')`;
				yield* sql`insert into ${sql(partialWfSchema)}.workflow_steps (step_id, run_id) values (${`step_${partialRun}`}, ${partialRun})`;

				assert.strictEqual(yield* pruneExpiredWorkflowRuns({ retentionDays: 7, workflowSchema: partialWfSchema }), 1);
				assert.lengthOf(yield* sql`select 1 from ${sql(partialWfSchema)}.workflow_runs where id = ${partialRun}`, 0);
				assert.lengthOf(yield* sql`select 1 from ${sql(partialWfSchema)}.workflow_steps where run_id = ${partialRun}`, 0);
			}),
		);
	});
});
