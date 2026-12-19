/**
 * Schedules' runs (run.ts, Schedules.ts' claims, Replies.startUnattended), on a real
 * Postgres (TEST_DATABASE_URL), in a schema of their own that the last step drops. Workflow's
 * runtime is a fake: it hands out run ids and records each turn it was asked to start, and
 * plays a canned reply as the model's. The rest is the app's layer, with memory, Python and
 * OpenRouter off: OpenRouter's list can't be read, so every model on Ponder's list is available.
 *
 * Each test starts with no schedules, so the claims it sees are its own.
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { afterAll, assert, beforeAll, beforeEach, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Hono } from "hono";
import type { WorkflowReadableStream } from "workflow/api";
import { AUTO_MODEL_ID } from "../../shared/auto-model.ts";
import type { ScheduleRule } from "../../shared/schedules.ts";
import type { SignedInEnv } from "../auth.ts";
import { jsonBody } from "../test-json.ts";
import type { ChatTurn } from "../workflow/chat.ts";
import type { Services } from "../runtime/layer.ts";
import type { Replies as RepliesService } from "../workflow/replies.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedule_runs_${tag}`;
useTestSchema(schema);

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const Runs = await import("../telemetry/Runs.ts");
const Settings = await import("../settings/Settings.ts");
const Credits = await import("../credits/Credits.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const ConnectorStore = await import("../mcp/ConnectorStore.ts");
const Invites = await import("../people/Invites.ts");
const Teams = await import("../teams/Teams.ts");
const ThreadRuns = await import("../workflow/runs.ts");
const ApprovalUses = await import("../workflow/approval-uses.ts");
const PythonState = await import("../python/state.ts");
const Sandbox = await import("../python/pyodide.ts");
const Memory = await import("../memory.ts");
const Replies = await import("../workflow/replies.ts");
const WorkflowRuns = await import("../workflow/WorkflowRuns.ts");
const { saveReply } = await import("../workflow/reply.ts");
const Schedules = await import("./Schedules.ts");
const Run = await import("./run.ts");
const { schedulesApi } = await import("./routes.ts");

const who = { ana: `ana-${tag}`, bob: `bob-${tag}`, cat: `cat-${tag}` } as const;
type Who = keyof typeof who;

/** Workflow's runtime: the turns it started, in order, and the reply the model gives. */
const workflow = { turns: [] as { runId: string; turn: ChatTurn }[] };
const REPLY: ModelCallStreamPart[] = [
	{ type: "text-start", id: "t" },
	{ type: "text-delta", id: "t", text: "Here is your digest." },
	{ type: "text-end", id: "t" },
];
const replyStream = () =>
	Object.assign(
		new ReadableStream<ModelCallStreamPart>({
			start: (controller) => {
				for (const part of REPLY) controller.enqueue(part);
				controller.close();
			},
		}),
		{ getTailIndex: async () => REPLY.length - 1 },
	) as WorkflowReadableStream<ModelCallStreamPart>;
const fakeWorkflow = Layer.succeed(
	WorkflowRuns.WorkflowRuns,
	WorkflowRuns.WorkflowRuns.of({
		start: (turn) =>
			Effect.sync(() => {
				const runId = `wrun_01KSCHED${tag.toUpperCase().padEnd(8, "0")}${String(workflow.turns.length).padStart(10, "0")}`;
				workflow.turns.push({ runId, turn });
				return runId;
			}),
		status: () => Effect.succeed("running"),
		cancel: () => Effect.void,
		readable: () => Effect.sync(replyStream),
		endStream: () => Effect.void,
	}),
);

/** Runs on the app's runtime, with Replies on the fake Workflow. */
const run = <A, E>(effect: Effect.Effect<A, E, Services | RepliesService>) =>
	runPromise(Effect.provide(effect, Layer.fresh(Replies.layer).pipe(Layer.provide(fakeWorkflow))));
const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/schedules", schedulesApi);
async function call<Body = unknown>(person: Who, method: string, path: string) {
	const response = await app.request(path, { method, headers: { "x-test-user": who[person] } });
	return { status: response.status, body: await jsonBody<Body>(response) };
}

type Row = { rule?: ScheduleRule; nextRunAt?: Date | null; model?: string; workspaceId?: string | null; web?: "off" | "search"; title?: string; enabled?: boolean };
let made = 0;
/** A schedule of the person's, due `nextRunAt` (a minute ago by default). */
async function schedule(person: Who, row: Row = {}) {
	const id = `sched-${tag}-${made++}`;
	const rule = row.rule ?? { freq: "daily", hour: 7, minute: 0 };
	await database(
		(sql) => sql`
			insert into schedules (id, owner, title, prompt, model, web, workspace_id, rule, timezone, enabled, next_run_at)
			values (${id}, ${who[person]}, ${row.title ?? "Digest"}, 'Summarise the news.', ${row.model ?? AUTO_MODEL_ID}, ${row.web ?? "search"},
				${row.workspaceId ?? null}, ${sql.json(rule)}, 'Asia/Kolkata', ${row.enabled ?? true},
				${row.nextRunAt === undefined ? new Date(Date.now() - 60_000) : row.nextRunAt})`,
	);
	return id;
}
type ScheduleState = { enabled: boolean; next_run_at: Date | null; paused_reason: string | null; last_run_at: Date | null };
const stateOf = async (id: string) =>
	(await database((sql) => sql<ScheduleState>`select enabled, next_run_at, paused_reason, last_run_at from schedules where id = ${id}`))[0]!;
type RunRow = { id: string; status: string; thread_id: string | null; run_id: string | null; error: string | null; scheduled_for: Date };
const runsOf = (id: string) =>
	database((sql) => sql<RunRow>`select id, status, thread_id, run_id, error, scheduled_for from schedule_runs where schedule_id = ${id} order by scheduled_for`);

describe.skipIf(!base)("schedule runs", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const person of Object.keys(who) as Who[]) {
					yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${`${person}-${tag}@example.invalid`}, 'user')`;
				}
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				yield* Credits.Credits.use((credits) => credits.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				yield* Invites.Invites.use((invites) => invites.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
				yield* ApprovalUses.ApprovalUses.use((uses) => uses.migrate);
				yield* PythonState.PythonState.use((states) => states.migrate);
				yield* Schedules.Schedules.use((service) => service.migrate);
				yield* Sandbox.Sandbox.use((sandbox) => sandbox.turnOff);
			}),
		);
	});

	beforeEach(async () => {
		await database((sql) => sql`delete from schedules`);
		await database((sql) => sql`update thread_runs set finished_at = now() where finished_at is null`);
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("claims at most 20 due schedules a sweep, each once, even when two sweeps claim at once", async () => {
		const ids = new Set<string>();
		for (let i = 0; i < 25; i++) ids.add(await schedule("ana"));
		// Not due yet, and paused: neither is claimed.
		await schedule("ana", { nextRunAt: new Date(Date.now() + 3600_000) });
		await schedule("ana", { enabled: false });

		const [one, two] = await run(Effect.all([Schedules.Schedules.use((s) => s.claimDue), Schedules.Schedules.use((s) => s.claimDue)], { concurrency: "unbounded" }));
		const first = [...one, ...two];
		assert.isAtMost(one.length, 20);
		assert.isAtMost(two.length, 20);
		const rest = await run(Schedules.Schedules.use((s) => s.claimDue));
		const claimed = [...first, ...rest].map((claim) => claim.scheduleId);
		assert.strictEqual(claimed.length, 25);
		assert.deepStrictEqual(new Set(claimed), ids);
		assert.deepStrictEqual(await run(Schedules.Schedules.use((s) => s.claimDue)), []);

		// Each has its next run, strictly after now, and its claim's chat.
		const claim = first[0]!;
		const state = await stateOf(claim.scheduleId);
		assert.isTrue(state.enabled);
		assert.isTrue(state.next_run_at!.getTime() > Date.now());
		assert.isNotNull(state.last_run_at);
		assert.strictEqual(claim.threadId, Schedules.threadIdFor(claim.runId));
		assert.deepInclude((await runsOf(claim.scheduleId))[0], { status: "claimed", thread_id: claim.threadId, run_id: null });
	});

	it("claims one time once: a run already recorded for it starts nothing, and the schedule moves on", async () => {
		const id = await schedule("ana");
		const { next_run_at } = await stateOf(id);
		await database((sql) => sql`insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, status) values (${`done-${tag}`}, ${id}, ${next_run_at}, 'x', 'done')`);
		assert.deepStrictEqual(await run(Schedules.Schedules.use((s) => s.claimDue)), []);
		assert.isTrue((await stateOf(id)).next_run_at!.getTime() > Date.now());
		assert.deepStrictEqual((await runsOf(id)).map((row) => row.status), ["done"]);
	});

	it("records a run later than its grace as missed, and does not start it", async () => {
		// A daily run 2 hours late: its grace is an hour.
		const daily = await schedule("ana", { nextRunAt: new Date(Date.now() - 2 * 3600_000) });
		// An hourly run 40 minutes late: its grace is half its hour.
		const hourly = await schedule("ana", { rule: { freq: "hourly", minute: 0 }, nextRunAt: new Date(Date.now() - 40 * 60_000) });
		// A daily run 40 minutes late is still in its grace.
		const late = await schedule("ana", { nextRunAt: new Date(Date.now() - 40 * 60_000) });

		const claims = await run(Schedules.Schedules.use((s) => s.claimDue));
		assert.deepStrictEqual(
			claims.map((claim) => claim.scheduleId),
			[late],
		);
		for (const id of [daily, hourly]) {
			const [missed] = await runsOf(id);
			assert.deepInclude(missed, { status: "missed", thread_id: null });
			assert.isTrue((await stateOf(id)).next_run_at!.getTime() > Date.now());
		}
	});

	it("turns a one-time schedule off once it is claimed", async () => {
		const once = await schedule("ana", { rule: { freq: "once", runAt: "2026-01-01T09:00" } });
		const [claim] = await run(Schedules.Schedules.use((s) => s.claimDue));
		assert.strictEqual(claim?.scheduleId, once);
		assert.deepInclude(await stateOf(once), { enabled: false, next_run_at: null, paused_reason: null });
	});

	it("turns a schedule off once its last day has run", async () => {
		const ended = await schedule("ana", { rule: { freq: "daily", hour: 9, minute: 0, until: "2026-01-01" } });
		const [claim] = await run(Schedules.Schedules.use((s) => s.claimDue));
		assert.strictEqual(claim?.scheduleId, ended);
		assert.deepInclude(await stateOf(ended), { enabled: false, next_run_at: null, paused_reason: null });
	});

	it("starts a due schedule in a new unread chat, titled by its day, with the schedule's model, web mode and workspace", async () => {
		const workspace = await runPromise(Workspaces.Workspaces.use((workspaces) => workspaces.create({ id: who.ana, email: `${who.ana}@example.invalid` }, { name: `Notes ${tag}`, description: "", instructions: "", icon: null })));
		const model = "anthropic/claude-haiku-5.5";
		const id = await schedule("ana", { model, web: "off", workspaceId: workspace.id, title: "Morning digest" });
		const started = workflow.turns.length;

		await run(Run.startDueSchedules);

		const [row] = await runsOf(id);
		const turn = workflow.turns[started]!;
		assert.deepInclude(row, { status: "started", run_id: turn.runId, error: null });
		assert.deepInclude(turn.turn, { threadId: row!.thread_id!, owner: who.ana, web: "off", workspaceId: workspace.id, continued: null });
		assert.strictEqual(turn.turn.model.id, model);

		const threadId = row!.thread_id!;
		const [thread] = await database(
			(sql) => sql<{ title: string; schedule_id: string; unread: boolean; workspace_id: string; messages: UIMessage[] }>`
				select title, schedule_id, unread, workspace_id, messages from threads where id = ${threadId}`,
		);
		const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(row!.scheduled_for);
		assert.deepInclude(thread, { title: `Morning digest · ${day}`, schedule_id: id, unread: true, workspace_id: workspace.id });
		assert.deepInclude(thread!.messages[0], { role: "user", metadata: { web: "off" } });
		assert.deepStrictEqual(thread!.messages[0]!.parts, [{ type: "text", text: "Summarise the news." }]);

		const active = await runPromise(ThreadRuns.ThreadRuns.use((runs) => runs.active(threadId)));
		assert.strictEqual(active._tag === "Some" && active.value.runId, turn.runId);

		// In the person's list: marked as the schedule's, and unread until they open it.
		const listed = (await runPromise(Threads.Threads.use((threads) => threads.list(who.ana)))).find((each) => each.id === threadId);
		assert.deepInclude(listed, { scheduleId: id, unread: true, title: thread!.title });
		assert.isTrue(await runPromise(Threads.Threads.use((threads) => threads.markRead(threadId, who.ana))));
		assert.isFalse(await runPromise(Threads.Threads.use((threads) => threads.markRead(threadId, who.bob))));
		const read = (await runPromise(Threads.Threads.use((threads) => threads.list(who.ana)))).find((each) => each.id === threadId);
		assert.isUndefined(read?.unread);
	});

	it("saves a schedule's reply without remembering it; a chat the person started is remembered", async () => {
		const id = await schedule("ana");
		const started = workflow.turns.length;
		await run(Run.startDueSchedules);
		const { runId, turn } = workflow.turns[started]!;
		const ordinary = `thread-ordinary-${tag}`;
		await run(Threads.Threads.use((threads) => threads.save(ordinary, who.ana, [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }])));

		const remembered: string[] = [];
		const saving = (threadId: string, reply: string) =>
			Effect.gen(function* () {
				const memory = yield* Memory.Memory;
				yield* saveReply(threadId, who.ana, reply, "auto").pipe(
					Effect.provideService(Memory.Memory, { ...memory, rememberTurn: (ctx) => Effect.sync(() => void remembered.push(ctx.threadId)) }),
					Effect.provide(fakeWorkflow),
				);
			});
		await runPromise(saving(turn.threadId, runId));
		await runPromise(saving(ordinary, `wrun_ordinary_${tag}`));

		assert.deepStrictEqual(remembered, [ordinary]);
		const messages = await runPromise(Threads.Threads.use((threads) => threads.load(turn.threadId)));
		assert.deepStrictEqual(
			messages.map((message) => message.role),
			["user", "assistant"],
		);
		assert.deepInclude(messages[1]!.parts.find((part) => part.type === "text"), { text: "Here is your digest." });
		assert.lengthOf(await runsOf(id), 1);
	});

	it("skips a run when the person is out of credits, without pausing the schedule", async () => {
		await runPromise(Credits.Credits.use((credits) => credits.setDailyCredits(who.cat, 0)));
		const id = await schedule("cat");
		const started = workflow.turns.length;
		await run(Run.startDueSchedules);
		assert.strictEqual(workflow.turns.length, started);
		const [row] = await runsOf(id);
		assert.strictEqual(row?.status, "skipped_credits");
		assert.match(row!.error!, /today's credits/);
		assert.deepInclude(await stateOf(id), { enabled: true, paused_reason: null });
		await runPromise(Credits.Credits.use((credits) => credits.setDailyCredits(who.cat, null)));
	});

	it("skips a run while the person has too many replies going, and tries it once more 5 minutes later", async () => {
		const busy = [0, 1, 2].map((n) => `thread-busy-${tag}-${n}`);
		await run(
			Effect.gen(function* () {
				const threads = yield* Threads.Threads;
				const runs = yield* ThreadRuns.ThreadRuns;
				for (const [n, threadId] of busy.entries()) {
					yield* threads.save(threadId, who.bob, []);
					yield* runs.setActive(threadId, `wrun_busy_${tag}_${n}`, "auto");
				}
			}),
		);
		const id = await schedule("bob");
		await run(Run.startDueSchedules);
		assert.strictEqual((await runsOf(id))[0]?.status, "skipped_busy");

		// Not before 5 minutes.
		assert.deepStrictEqual(await run(Schedules.Schedules.use((s) => s.claimBusyRetries)), []);
		await database((sql) => sql`update schedule_runs set created_at = now() - interval '6 minutes' where schedule_id = ${id}`);
		// Still busy: skipped again, and not retried a second time.
		await run(Run.startDueSchedules);
		assert.strictEqual((await runsOf(id))[0]?.status, "skipped_busy");
		assert.deepStrictEqual(await run(Schedules.Schedules.use((s) => s.claimBusyRetries)), []);

		// Once more, after the replies end: this time it starts.
		await database((sql) => sql`update schedule_runs set busy_retries = 0 where schedule_id = ${id}`);
		await database((sql) => sql`update thread_runs set finished_at = now() where thread_id in ${sql.in(busy)}`);
		await run(Run.startDueSchedules);
		const [row] = await runsOf(id);
		assert.strictEqual(row?.status, "started");
		assert.lengthOf(await runsOf(id), 1);
	});

	it("starts a run that a crash left claimed, once, and never a second run for a chat that has one", async () => {
		const id = await schedule("ana");
		const [claim] = await run(Schedules.Schedules.use((s) => s.claimDue));
		// Not stale yet: a claim younger than 2 minutes is being started.
		assert.deepStrictEqual(await run(Schedules.Schedules.use((s) => s.claimStale)), []);
		await database((sql) => sql`update schedule_runs set created_at = now() - interval '3 minutes' where id = ${claim!.runId}`);

		const started = workflow.turns.length;
		await run(Run.startDueSchedules);
		assert.strictEqual(workflow.turns.length, started + 1);
		const [row] = await runsOf(id);
		assert.deepInclude(row, { status: "started", run_id: workflow.turns[started]!.runId, thread_id: claim!.threadId });

		// A crash after the workflow started and before the claim recorded it: the chat's run is found, and none starts.
		await database((sql) => sql`update schedule_runs set status = 'claimed', run_id = null where id = ${claim!.runId}`);
		await run(Run.startDueSchedules);
		assert.strictEqual(workflow.turns.length, started + 1);
		assert.deepInclude((await runsOf(id))[0], { status: "started", run_id: workflow.turns[started]!.runId });

		// A claim left past its grace is missed.
		const late = await schedule("ana");
		const [lateClaim] = await run(Schedules.Schedules.use((s) => s.claimDue));
		await database((sql) => sql`update schedule_runs set created_at = now() - interval '2 hours', scheduled_for = now() - interval '2 hours' where id = ${lateClaim!.runId}`);
		await run(Run.startDueSchedules);
		assert.strictEqual((await runsOf(late))[0]?.status, "missed");
		assert.strictEqual(workflow.turns.length, started + 1);
	});

	it("pauses a schedule whose workspace was deleted, whose model is gone, or whose owner is banned", async () => {
		const workspace = await runPromise(Workspaces.Workspaces.use((workspaces) => workspaces.create({ id: who.ana, email: `${who.ana}@example.invalid` }, { name: `Gone ${tag}`, description: "", instructions: "", icon: null })));
		const inWorkspace = await schedule("ana", { workspaceId: workspace.id });
		await database((sql) => sql`update workspaces set deleted_at = now() where id = ${workspace.id}`);
		const removedModel = await schedule("ana", { model: "lab/removed-model" });
		const started = workflow.turns.length;
		await run(Run.startDueSchedules);

		for (const [id, reason] of [
			[inWorkspace, Run.PAUSED.workspace],
			[removedModel, Run.PAUSED.model],
		] as const) {
			assert.deepInclude(await stateOf(id), { enabled: false, next_run_at: null, paused_reason: reason });
			assert.deepInclude((await runsOf(id))[0], { status: "failed", error: reason });
		}

		await database((sql) => sql`update users set banned = true where id = ${who.cat}`);
		const banned = await schedule("cat");
		await run(Run.startDueSchedules);
		assert.deepInclude(await stateOf(banned), { enabled: false, paused_reason: Run.PAUSED.account });
		await database((sql) => sql`update users set banned = null where id = ${who.cat}`);
		assert.strictEqual(workflow.turns.length, started);
	});

	it("runs a schedule now through the same start: its owner only, saying why one can't start", async () => {
		const id = await schedule("bob", { nextRunAt: new Date(Date.now() + 3600_000) });
		const started = workflow.turns.length;
		const outcome = await run(Run.runNow(id, who.bob));
		assert.strictEqual(outcome.status, "started");
		assert.strictEqual(workflow.turns.length, started + 1);
		const [row] = await runsOf(id);
		assert.deepInclude(row, { status: "started", run_id: workflow.turns[started]!.runId });
		// Its next run stays where it was.
		assert.isTrue((await stateOf(id)).next_run_at!.getTime() > Date.now() + 3000_000);

		const refused = await run(Effect.flip(Run.runNow(id, who.ana)));
		assert.strictEqual(refused._tag, "ScheduleNotFound");

		// Through the route: the failures that need no workflow.
		assert.strictEqual((await call("ana", "POST", `/api/schedules/${id}/run`)).status, 404);
		await runPromise(Credits.Credits.use((credits) => credits.setDailyCredits(who.bob, 0)));
		const broke = await call<{ error: string }>("bob", "POST", `/api/schedules/${id}/run`);
		assert.strictEqual(broke.status, 402);
		assert.match(broke.body.error, /today's credits/);
		await runPromise(Credits.Credits.use((credits) => credits.setDailyCredits(who.bob, null)));
		await database((sql) => sql`update schedules set model = 'lab/removed-model' where id = ${id}`);
		const gone = await call<{ error: string }>("bob", "POST", `/api/schedules/${id}/run`);
		assert.strictEqual(gone.status, 400);
		assert.strictEqual(gone.body.error, `Paused: ${Run.PAUSED.model}`);
		assert.deepInclude(await stateOf(id), { enabled: false, paused_reason: Run.PAUSED.model });
	});

	it("titles an hourly schedule's chat with its time too", () => {
		const title = Run.threadTitle({ title: "Prices", scheduledFor: new Date("2026-12-06T03:30:00Z"), timezone: "Asia/Kolkata", rule: { freq: "hourly", minute: 0 } });
		assert.strictEqual(title, "Prices · 6 Dec, 9:00 AM");
		assert.strictEqual(Run.threadTitle({ title: "Prices", scheduledFor: new Date("2026-09-06T03:30:00Z"), timezone: "Asia/Kolkata", rule: { freq: "daily", hour: 9, minute: 0 } }), "Prices · 6 Sep");
		assert.strictEqual(Run.threadTitle({ title: "Digest", scheduledFor: new Date("2026-12-06T20:00:00Z"), timezone: "Asia/Kolkata", rule: { freq: "daily", hour: 1, minute: 30 } }), "Digest · 7 Dec");
	});
});
