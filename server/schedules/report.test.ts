/**
 * How schedules' runs end (report.ts, Schedules.ts' finishedRuns and settle) and what
 * Settings → Schedules reads of them (the 30-day numbers and the run history), on a real
 * Postgres (TEST_DATABASE_URL), in a schema of their own that the last step drops.
 *
 * Each test writes a started run as the sweep leaves it (schedule_runs), its chat as the
 * reply saved it (threads), the workflow run's end (thread_runs) and its model calls (runs),
 * then reads what the report made of them.
 */
import { afterAll, assert, beforeAll, beforeEach, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { ScheduleRunView, ScheduleView } from "../../shared/schedules.ts";
import type { SignedInEnv } from "../auth.ts";
import { jsonBody } from "../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedule_report_${tag}`;
useTestSchema(schema);

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const Runs = await import("../telemetry/Runs.ts");
const Settings = await import("../settings/Settings.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const ConnectorStore = await import("../mcp/ConnectorStore.ts");
const Teams = await import("../teams/Teams.ts");
const ThreadRuns = await import("../workflow/runs.ts");
const Schedules = await import("./Schedules.ts");
const { reportFinishedSchedules, PAUSED_FAILURES, PAUSED_CONNECTOR } = await import("./report.ts");
const { schedulesApi } = await import("./routes.ts");

const ana = `ana-${tag}`;
const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));
const report = () => runPromise(reportFinishedSchedules);

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		c.set("user", { id: ana, email: `${ana}@example.invalid`, name: "ana" } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/schedules", schedulesApi);
async function get<Body>(path: string) {
	const response = await app.request(path);
	return { status: response.status, body: await jsonBody<Body>(response) };
}

let made = 0;
async function schedule(failures = 0) {
	const id = `sched-${tag}-${made++}`;
	await database(
		(sql) => sql`
			insert into schedules (id, owner, title, prompt, model, rule, timezone, next_run_at, consecutive_failures)
			values (${id}, ${ana}, 'Digest', 'Summarise the news.', 'auto', ${sql.json({ freq: "daily", hour: 7, minute: 0 })}, 'UTC',
				${new Date(Date.now() + 3600_000)}, ${failures})`,
	);
	return id;
}

const user: UIMessage = { id: "u", role: "user", parts: [{ type: "text", text: "Summarise the news." }] };
const said = (text: string): UIMessage => ({ id: "a", role: "assistant", parts: [{ type: "text", text }] });
const waiting: UIMessage = {
	id: "a",
	role: "assistant",
	parts: [
		{ type: "text", text: "I need to post this." },
		{ type: "tool-connector_call", toolCallId: "c1", state: "approval-requested", input: { tool: "linear__create_issue" }, approval: { id: "ap1" } },
	],
} as UIMessage;
const signedOut: UIMessage = {
	id: "a",
	role: "assistant",
	parts: [
		{
			type: "tool-connector_call",
			toolCallId: "c1",
			state: "output-available",
			input: { tool: "linear__list_issues" },
			output: "Linear needs the person to sign in again, in Settings, Connectors. Tell them, and don't try its tools again in this reply.",
		},
		{ type: "text", text: "Linear needs you to sign in again." },
	],
} as UIMessage;

type Cost = { usd: number; functionId?: string; finish?: string; at?: Date };
type End = { messages?: UIMessage[]; failed?: boolean; cancelled?: boolean; finished?: boolean; costs?: Cost[]; startedAgo?: number; createdAgo?: number };
/** A started run of the schedule, whose workflow run ended as `end` says. */
async function started(scheduleId: string, end: End = {}) {
	const n = made++;
	const runId = `run-${tag}-${n}`;
	const threadId = `sched-${runId}`;
	const workflowRunId = `wrun_${tag}_${n}`;
	const startedAt = new Date(Date.now() - (end.startedAgo ?? 90_000));
	const createdAt = new Date(Date.now() - (end.createdAgo ?? 90_000) + (end.createdAgo === undefined ? n : 0));
	await database((sql) =>
		Effect.gen(function* () {
			yield* sql`
				insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, run_id, status, started_at, created_at)
				values (${runId}, ${scheduleId}, ${createdAt}, ${threadId}, ${workflowRunId}, 'started', ${startedAt}, ${createdAt})`;
			yield* sql`
				insert into threads (id, owner, messages, title, schedule_id, unread)
				values (${threadId}, ${ana}, ${sql.json(end.messages ?? [user, said("Here is your digest.")])}, 'Digest', ${scheduleId}, false)`;
			yield* sql`
				insert into thread_runs (thread_id, run_id, model, started_at, finished_at, cancelled, failed)
				values (${threadId}, ${workflowRunId}, 'auto', ${startedAt}, ${end.finished === false ? null : new Date(startedAt.getTime() + 42_000)},
					${end.cancelled ?? false}, ${end.failed ?? false})`;
		}),
	);
	await charge(threadId, workflowRunId, end.costs ?? []);
	return { runId, threadId, workflowRunId };
}

/** Model calls of the chat's workflow run, each made `at` (now by default). */
async function charge(threadId: string, workflowRunId: string, costs: Cost[]) {
	await database((sql) =>
		Effect.gen(function* () {
			let call = 0;
			for (const cost of costs) {
				yield* sql`
					insert into runs (id, thread_id, "user", function_id, model, steps, input_tokens, output_tokens, cached_tokens, cost_usd, duration_ms, finish_reason, created_at)
					values (${`${workflowRunId}:${call++}`}, ${threadId}, ${ana}, ${cost.functionId ?? "chat"}, 'm', 1, 1, 1, 0, ${cost.usd}, 1, ${cost.finish ?? "stop"},
						${cost.at ?? new Date()})`;
			}
		}),
	);
}

/**
 * The person carried on in the run's chat: its messages are now `messages`, and its latest
 * workflow run (`workflowRunId`) began `startedAgo` ms ago and finished, carrying on the
 * message `continues` (an approval answered) or none (a turn of their own).
 */
async function carriedOn(threadId: string, workflowRunId: string, messages: UIMessage[], { continues = null, startedAgo = 20_000, failed = false }: { continues?: string | null; startedAgo?: number; failed?: boolean } = {}) {
	const startedAt = new Date(Date.now() - startedAgo);
	await database((sql) =>
		Effect.gen(function* () {
			yield* sql`update threads set messages = ${sql.json(messages)}, unread = false where id = ${threadId}`;
			yield* sql`
				update thread_runs set run_id = ${workflowRunId}, message_id = ${continues}, started_at = ${startedAt},
					finished_at = ${new Date(startedAt.getTime() + 10_000)}, failed = ${failed}, cancelled = false
				where thread_id = ${threadId}`;
		}),
	);
}

type RunRow = {
	status: string;
	error: string | null;
	finished_at: Date | null;
	duration_ms: number | null;
	cost_usd: number | null;
	reconnect: boolean;
	run_id: string | null;
	notified_at: Date | null;
};
const runOf = async (runId: string) =>
	(await database((sql) => sql<RunRow>`select status, error, finished_at, duration_ms, cost_usd, reconnect, run_id, notified_at from schedule_runs where id = ${runId}`))[0]!;
const toNotify = () => runPromise(Schedules.Schedules.use((service) => service.toNotify));
type ScheduleRow = { enabled: boolean; paused_reason: string | null; next_run_at: Date | null; consecutive_failures: number };
const scheduleOf = async (id: string) =>
	(await database((sql) => sql<ScheduleRow>`select enabled, paused_reason, next_run_at, consecutive_failures from schedules where id = ${id}`))[0]!;
const unread = async (threadId: string) => (await database((sql) => sql<{ unread: boolean }>`select unread from threads where id = ${threadId}`))[0]!.unread;

describe.skipIf(!base)("schedule run reports", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				yield* sql`insert into users (id, name, email, role) values (${ana}, 'ana', ${`${ana}@example.invalid`}, 'user')`;
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
				yield* Schedules.Schedules.use((service) => service.migrate);
			}),
		);
	});

	beforeEach(async () => {
		await database((sql) => sql`delete from schedules`);
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("settles a finished run as done, with its duration and the cost of all its thread's charged calls, and marks its chat unread", async () => {
		const id = await schedule(2);
		const { runId, threadId } = await started(id, {
			costs: [
				{ usd: 0.002, finish: "tool-calls" },
				{ usd: 0.003 },
				// Its web search and its compaction are charged to the run too.
				{ usd: 0.001, functionId: "web-search" },
				// A call cut short costs nothing.
				{ usd: 5, finish: "interrupted" },
			],
		});

		const settled = await report();

		const row = await runOf(runId);
		assert.deepInclude(row, { status: "done", error: null, duration_ms: 42_000, reconnect: false });
		assert.closeTo(row.cost_usd!, 0.006, 1e-9);
		assert.isNotNull(row.finished_at);
		assert.isTrue(await unread(threadId));
		assert.strictEqual((await scheduleOf(id)).consecutive_failures, 0);
		// What the emails (#109) need, once.
		assert.deepStrictEqual(
			settled.map((each) => ({ runId: each.runId, status: each.status, threadId: each.threadId, paused: each.paused })),
			[{ runId, status: "done", threadId, paused: false }],
		);
		assert.deepStrictEqual(await report(), []);
	});

	it("leaves a run that is still going", async () => {
		const id = await schedule();
		const { runId } = await started(id, { finished: false });
		assert.deepStrictEqual(await report(), []);
		assert.strictEqual((await runOf(runId)).status, "started");
	});

	it("settles a run that waits for a tool's approval as needs_approval, and resets the failures", async () => {
		const id = await schedule(2);
		const { runId, threadId } = await started(id, { messages: [user, waiting] });

		const [settled] = await report();

		assert.deepInclude(await runOf(runId), { status: "needs_approval", error: null });
		assert.strictEqual(settled?.status, "needs_approval");
		assert.isTrue(await unread(threadId));
		assert.deepInclude(await scheduleOf(id), { consecutive_failures: 0, enabled: true });
	});

	it("settles a run that waits for an approval as done once the person approved it in the chat, with the approval's cost, and no second email", async () => {
		const id = await schedule();
		const { runId, threadId } = await started(id, { messages: [user, waiting], costs: [{ usd: 0.002, at: new Date(Date.now() - 60_000) }] });
		await report();
		assert.strictEqual((await runOf(runId)).status, "needs_approval");
		// Its email went (notify.ts).
		const notifiedAt = new Date(Date.now() - 30_000);
		await database((sql) => sql`update schedule_runs set notified_at = ${notifiedAt} where id = ${runId}`);
		const before = await get<{ schedule: ScheduleView }>(`/api/schedules/${id}`);
		assert.strictEqual(before.body.schedule.lastRunStatus, "needs_approval");

		// The person approved the tool in the chat: a run carried on the reply, and finished it.
		const approved = {
			id: "a",
			role: "assistant",
			parts: [
				{ type: "text", text: "I need to post this." },
				{ type: "tool-connector_call", toolCallId: "c1", state: "output-available", input: { tool: "linear__create_issue" }, output: "Created." },
				{ type: "text", text: "Posted." },
			],
		} as UIMessage;
		const continuation = `wrun_${tag}_approved_${made++}`;
		await carriedOn(threadId, continuation, [user, approved], { continues: "a" });
		await charge(threadId, continuation, [{ usd: 0.003 }]);

		const [settled] = await report();

		const row = await runOf(runId);
		assert.deepInclude(row, { status: "done", error: null, run_id: continuation });
		assert.closeTo(row.cost_usd!, 0.005, 1e-9);
		assert.strictEqual(row.notified_at?.getTime(), notifiedAt.getTime());
		assert.deepInclude(settled, { runId, status: "done", paused: false });
		assert.notInclude(
			(await toNotify()).map((each) => each.runId),
			runId,
		);
		const after = await get<{ schedule: ScheduleView }>(`/api/schedules/${id}`);
		// Settings no longer asks for the person's attention (web/schedules/api.ts, needsAttention).
		assert.strictEqual(after.body.schedule.lastRunStatus, "done");
		assert.deepInclude(after.body.schedule.stats, { successCount: 1, needsApprovalCount: 0 });
		assert.deepStrictEqual(await report(), []);
	});

	it("keeps a run that waits for an approval while the person chats on without answering it, and reads it once per run", async () => {
		const id = await schedule();
		const { runId, threadId } = await started(id, { messages: [user, waiting] });
		await report();
		// The person asked something else; the tool still waits for their approval in the run's turn.
		const later = `wrun_${tag}_later_${made++}`;
		await carriedOn(threadId, later, [user, waiting, { id: "u2", role: "user", parts: [{ type: "text", text: "And the weather?" }] }, said("Sunny.")]);

		assert.deepStrictEqual(await report(), []);
		assert.deepInclude(await runOf(runId), { status: "needs_approval", run_id: later });
		assert.deepStrictEqual(await report(), []);
	});

	it("settles a run by its own turn and cost when the person chatted on in its chat before the report", async () => {
		const id = await schedule();
		const { runId, threadId } = await started(id, { costs: [{ usd: 0.002, at: new Date(Date.now() - 60_000) }] });
		// Before the sweep, the person asked more in the chat: that turn waits for an approval, and its run failed.
		const mine = `wrun_${tag}_mine_${made++}`;
		const asked: UIMessage = { id: "u2", role: "user", parts: [{ type: "text", text: "Post it to Linear." }] };
		await carriedOn(threadId, mine, [user, said("Here is your digest."), asked, { ...waiting, id: "b" }], { failed: true });
		await charge(threadId, mine, [{ usd: 0.5 }]);

		const [settled] = await report();

		const row = await runOf(runId);
		assert.deepInclude(row, { status: "done", error: null });
		assert.strictEqual(settled?.status, "done");
		assert.closeTo(row.cost_usd!, 0.002, 1e-9);
		assert.strictEqual((await scheduleOf(id)).consecutive_failures, 0);
	});

	it("fails a run whose connector needed a new sign-in, naming it, and counts the failure", async () => {
		const id = await schedule();
		const { runId } = await started(id, { messages: [user, signedOut] });

		await report();

		const row = await runOf(runId);
		assert.deepInclude(row, { status: "failed", reconnect: true });
		assert.include(row.error!, "Linear");
		assert.notInclude(row.error!, "Summarise");
		assert.deepInclude(await scheduleOf(id), { consecutive_failures: 1, enabled: true });
	});

	it("fails a run whose workflow failed or was stopped", async () => {
		const id = await schedule();
		const failed = await started(id, { failed: true });
		const stopped = await started(id, { cancelled: true });

		await report();

		assert.deepInclude(await runOf(failed.runId), { status: "failed", reconnect: false });
		assert.isNotNull((await runOf(failed.runId)).error);
		assert.deepInclude(await runOf(stopped.runId), { status: "failed" });
		assert.strictEqual((await scheduleOf(id)).consecutive_failures, 2);
	});

	it("pauses a schedule at its third failure in a row, saying why; a run that worked resets the count", async () => {
		const id = await schedule();
		await started(id, { failed: true });
		await started(id, { failed: true });
		await report();
		await started(id, { messages: [user, said("Fine.")] });
		await report();
		assert.deepInclude(await scheduleOf(id), { consecutive_failures: 0, enabled: true });

		for (let i = 0; i < 2; i++) await started(id, { failed: true });
		await report();
		assert.deepInclude(await scheduleOf(id), { consecutive_failures: 2, enabled: true });
		await started(id, { failed: true });
		const [third] = await report();

		assert.deepInclude(await scheduleOf(id), { consecutive_failures: 3, enabled: false, paused_reason: PAUSED_FAILURES, next_run_at: null });
		assert.deepInclude(third, { status: "failed", paused: true, pausedReason: PAUSED_FAILURES });
		// In the activity log, as Ponder's pause: the id and the kind only.
		const [event] = await database((sql) => sql<{ action: string; after: unknown }>`select action, after from admin_events where action = 'schedule.paused' order by id desc limit 1`);
		assert.deepStrictEqual(event, { action: "schedule.paused", after: { schedule: id, by: "ponder", reason: "failures" } });
	});

	it("pauses with a reconnect reason when the third failure in a row is a connector's sign-in", async () => {
		const id = await schedule(2);
		await started(id, { messages: [user, signedOut] });
		await report();
		assert.deepInclude(await scheduleOf(id), { enabled: false, paused_reason: PAUSED_CONNECTOR });
	});

	it("gives each schedule its latest run and its last 30 days of runs, and its run history a page at a time", async () => {
		const id = await schedule();
		const old = await started(id, { costs: [{ usd: 1 }], startedAgo: 40 * 86_400_000, createdAgo: 40 * 86_400_000 });
		await started(id, { costs: [{ usd: 0.004 }], startedAgo: 3 * 3600_000, createdAgo: 3 * 3600_000 });
		await started(id, { failed: true, costs: [{ usd: 0.001 }], startedAgo: 2 * 3600_000, createdAgo: 2 * 3600_000 });
		const newest = await started(id, { messages: [user, waiting], startedAgo: 3600_000, createdAgo: 3600_000 });
		await report();
		// A skipped run is in the history, but did not run.
		await database((sql) => sql`insert into schedule_runs (id, schedule_id, scheduled_for, status, error) values (${`skip-${tag}`}, ${id}, now() - interval '30 minutes', 'skipped_credits', 'Out of credits')`);

		const list = await get<{ schedules: ScheduleView[] }>("/api/schedules");
		const listed = list.body.schedules.find((each) => each.id === id)!;
		assert.strictEqual(listed.lastRunStatus, "skipped_credits");
		// The default is 1000 credits a US dollar.
		assert.deepStrictEqual(listed.stats, { runCount: 3, successCount: 1, failureCount: 1, needsApprovalCount: 1, totalCostUsd: 0.005, totalCredits: 5 });

		const first = await get<{ schedule: ScheduleView; runs: ScheduleRunView[]; nextOffset: number | null }>(`/api/schedules/${id}?limit=2`);
		assert.strictEqual(first.status, 200);
		assert.deepStrictEqual(first.body.schedule.stats, listed.stats);
		assert.deepStrictEqual(
			first.body.runs.map((run) => run.status),
			["skipped_credits", "needs_approval"],
		);
		assert.strictEqual(first.body.runs[0]!.threadId, null);
		assert.deepInclude(first.body.runs[1], { threadId: newest.threadId, durationMs: 42_000, costUsd: 0, credits: 0 });
		assert.strictEqual(first.body.nextOffset, 2);

		const rest = await get<{ runs: ScheduleRunView[]; nextOffset: number | null }>(`/api/schedules/${id}?limit=2&offset=2`);
		assert.deepStrictEqual(
			rest.body.runs.map((run) => run.status),
			["failed", "done"],
		);
		assert.deepInclude(rest.body.runs[1], { costUsd: 0.004, credits: 4 });
		assert.strictEqual(rest.body.nextOffset, 4);
		const last = await get<{ runs: ScheduleRunView[]; nextOffset: number | null }>(`/api/schedules/${id}?limit=2&offset=4`);
		assert.deepStrictEqual(
			last.body.runs.map((run) => run.id),
			[old.runId],
		);
		assert.isNull(last.body.nextOffset);
	});

	it("says a schedule needs a reconnect when its latest run failed on a connector's sign-in", async () => {
		const id = await schedule();
		await started(id, { messages: [user, signedOut] });
		await report();
		const { body } = await get<{ schedule: ScheduleView }>(`/api/schedules/${id}`);
		assert.isTrue(body.schedule.needsReconnect);
	});
});
