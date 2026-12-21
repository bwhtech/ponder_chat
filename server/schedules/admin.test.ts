/**
 * The admins' controls on Schedules (#108), on a real Postgres (TEST_DATABASE_URL), in a
 * schema of their own that the last step drops: the switch for Schedules and the most a
 * person may have (settings/Settings.ts), the activity log's schedule events (never the
 * prompt or the title), and scheduled runs' spend, charged as replies and shown apart
 * from chats on /admin. Workflow's runtime is a fake, as in execution.test.ts: it records
 * each turn it was asked to start.
 *
 * Each test starts with no schedules and Schedules on, with the default limit.
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { afterAll, assert, beforeAll, beforeEach, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Hono } from "hono";
import type { WorkflowReadableStream } from "workflow/api";
import { AUTO_MODEL_ID } from "../../shared/auto-model.ts";
import type { ScheduleView } from "../../shared/schedules.ts";
import type { SignedInEnv } from "../auth.ts";
import { jsonBody } from "../test-json.ts";
import type { ChatTurn } from "../workflow/chat.ts";
import type { Services } from "../runtime/layer.ts";
import type { Replies as RepliesService } from "../workflow/replies.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";
import type { CreateScheduleInput } from "./tools.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedule_admin_${tag}`;
useTestSchema(schema);

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const ReplyFeedback = await import("../threads/ReplyFeedback.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const AdminReports = await import("../admin/AdminReports.ts");
const Runs = await import("../telemetry/Runs.ts");
const ModelCalls = await import("../telemetry/ModelCalls.ts");
const Settings = await import("../settings/Settings.ts");
const Credits = await import("../credits/Credits.ts");
const ExtraCredits = await import("../credits/ExtraCredits.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const ConnectorStore = await import("../mcp/ConnectorStore.ts");
const Invites = await import("../people/Invites.ts");
const Teams = await import("../teams/Teams.ts");
const ThreadRuns = await import("../workflow/runs.ts");
const ApprovalUses = await import("../workflow/approval-uses.ts");
const PythonState = await import("../python/state.ts");
const Sandbox = await import("../python/pyodide.ts");
const Replies = await import("../workflow/replies.ts");
const WorkflowRuns = await import("../workflow/WorkflowRuns.ts");
const Schedules = await import("./Schedules.ts");
const Run = await import("./run.ts");
const Steps = await import("./tool-steps.ts");
const { schedulesApi } = await import("./routes.ts");

const who = { ana: `ana-${tag}`, bob: `bob-${tag}` } as const;
type Who = keyof typeof who;
const emailOf = (person: Who) => `${who[person]}@example.invalid`;

/** Workflow's runtime: the turns it started, in order. */
const workflow = { turns: [] as { runId: string; turn: ChatTurn }[] };
const replyStream = () =>
	Object.assign(new ReadableStream<ModelCallStreamPart>({ start: (controller) => controller.close() }), { getTailIndex: async () => -1 }) as WorkflowReadableStream<ModelCallStreamPart>;
const fakeWorkflow = Layer.succeed(
	WorkflowRuns.WorkflowRuns,
	WorkflowRuns.WorkflowRuns.of({
		start: (turn) =>
			Effect.sync(() => {
				const runId = `wrun_01KADMIN${tag.toUpperCase().padEnd(8, "0")}${String(workflow.turns.length).padStart(10, "0")}`;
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
const settings = <A, E>(use: (service: (typeof Settings)["Settings"]["Service"]) => Effect.Effect<A, E>) => runPromise(Settings.Settings.use(use));

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/schedules", schedulesApi);
async function call<Body = unknown>(person: Who, method: string, path: string, json?: unknown) {
	const headers: Record<string, string> = { "x-test-user": who[person] };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, body: await jsonBody<Body>(response) };
}

const PROMPT = "Summarise my secret project Nightjar's open issues.";
const TITLE = "Nightjar digest";
const fields = {
	title: TITLE,
	prompt: PROMPT,
	model: AUTO_MODEL_ID,
	web: "off",
	workspaceId: null,
	rule: { freq: "daily", hour: 7, minute: 0 },
	timezone: "Asia/Kolkata",
	notify: "every_run",
	includeReplyEmail: false,
};
const fromChat = { title: TITLE, prompt: PROMPT, rule: { freq: "daily", hour: 7, minute: 0 }, timezone: "Asia/Kolkata" } as CreateScheduleInput;

type One = { schedule: ScheduleView };
type Refusal = { error: string };
const create = (person: Who) => call<One & Refusal>(person, "POST", "/api/schedules", fields);
const createFromChat = (person: Who) => runPromise(Effect.result(Steps.createScheduleFromChat(who[person], fromChat)));

/** A due schedule of the person's, made straight in the table. */
let made = 0;
async function dueSchedule(person: Who, model = AUTO_MODEL_ID) {
	const id = `sched-${tag}-${made++}`;
	await database(
		(sql) => sql`
			insert into schedules (id, owner, title, prompt, model, web, rule, timezone, next_run_at)
			values (${id}, ${who[person]}, ${TITLE}, ${PROMPT}, ${model}, 'off', ${sql.json({ freq: "daily", hour: 7, minute: 0 })}, 'Asia/Kolkata', ${new Date(Date.now() - 60_000)})`,
	);
	return id;
}
const runsOf = (id: string) => database((sql) => sql<{ status: string }>`select status from schedule_runs where schedule_id = ${id}`);
type EventRow = { actor_id: string; actor_email: string; action: string; target: string | null; before: unknown; after: Record<string, unknown> | null };
const eventsOf = (scheduleId: string) =>
	database((sql) => sql<EventRow>`select actor_id, actor_email, action, target, before, after from admin_events where after->>'schedule' = ${scheduleId} order by id`);

describe.skipIf(!base)("admin controls on Schedules", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const person of Object.keys(who) as Who[]) yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${emailOf(person)}, 'user')`;
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* ReplyFeedback.ReplyFeedback.use((feedback) => feedback.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Settings.Settings.use((service) => service.migrate);
				yield* Credits.Credits.use((credits) => credits.migrate);
				yield* ExtraCredits.ExtraCredits.use((extra) => extra.migrate);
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
		await settings((service) => service.setSchedulesEnabled(true, "test-admin"));
		await settings((service) => service.setMaxSchedulesPerUser(Settings.DEFAULT_MAX_SCHEDULES_PER_USER, "test-admin"));
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("has Schedules on, and 10 a person, until an admin changes them", async () => {
		const found = await settings((service) => service.get);
		assert.deepInclude(found, { schedulesEnabled: true, maxSchedulesPerUser: 10 });
		await settings((service) => service.setSchedulesEnabled(false, "test-admin"));
		await settings((service) => service.setMaxSchedulesPerUser(3, "test-admin"));
		assert.deepInclude(await settings((service) => service.get), { schedulesEnabled: false, maxSchedulesPerUser: 3 });
	});

	describe("with Schedules off", () => {
		it("refuses a new schedule from Settings and from the chat, saying an admin turned them off", async () => {
			await settings((service) => service.setSchedulesEnabled(false, "test-admin"));
			const refused = await create("ana");
			assert.strictEqual(refused.status, 403);
			assert.match(refused.body.error, /admin/i);

			const fromTool = await createFromChat("ana");
			assert.isTrue(fromTool._tag === "Failure" && fromTool.failure._tag === "SchedulesDisabled");
			assert.lengthOf(await database((sql) => sql`select id from schedules`), 0);
		});

		it("refuses Run now", async () => {
			const id = (await create("bob")).body.schedule.id;
			await settings((service) => service.setSchedulesEnabled(false, "test-admin"));
			const started = workflow.turns.length;
			const refused = await call<Refusal>("bob", "POST", `/api/schedules/${id}/run`);
			assert.strictEqual(refused.status, 403);
			assert.match(refused.body.error, /admin/i);
			assert.strictEqual(workflow.turns.length, started);
			assert.lengthOf(await runsOf(id), 0);
		});

		it("makes the sweep claim nothing; turned on again, the due schedule runs", async () => {
			const id = await dueSchedule("ana");
			await settings((service) => service.setSchedulesEnabled(false, "test-admin"));
			const started = workflow.turns.length;
			await run(Run.startDueSchedules);
			assert.strictEqual(workflow.turns.length, started);
			assert.lengthOf(await runsOf(id), 0);

			await settings((service) => service.setSchedulesEnabled(true, "test-admin"));
			await run(Run.startDueSchedules);
			assert.strictEqual(workflow.turns.length, started + 1);
			assert.deepStrictEqual(
				(await runsOf(id)).map((row) => row.status),
				["started"],
			);
		});
	});

	describe("the most schedules a person may have", () => {
		it("refuses one more from Settings and from the chat; deleting one frees its place", async () => {
			await settings((service) => service.setMaxSchedulesPerUser(2, "test-admin"));
			const first = await create("ana");
			assert.strictEqual(first.status, 201);
			assert.isTrue((await createFromChat("ana"))._tag === "Success");

			const third = await create("ana");
			assert.strictEqual(third.status, 400);
			assert.match(third.body.error, /2 Schedules/);
			const fromTool = await createFromChat("ana");
			assert.isTrue(fromTool._tag === "Failure" && fromTool.failure._tag === "ScheduleLimitReached");
			// Another person's schedules are their own.
			assert.strictEqual((await create("bob")).status, 201);

			assert.strictEqual((await call("ana", "DELETE", `/api/schedules/${first.body.schedule.id}`)).status, 200);
			assert.strictEqual((await create("ana")).status, 201);
		});

		it("holds when two are made at once", async () => {
			await settings((service) => service.setMaxSchedulesPerUser(1, "test-admin"));
			const answers = await Promise.all([create("ana"), create("ana"), createFromChat("ana")]);
			const saved = answers.filter((answer) => ("status" in answer ? answer.status === 201 : answer._tag === "Success"));
			assert.lengthOf(saved, 1);
			assert.lengthOf(await database((sql) => sql`select id from schedules where owner = ${who.ana}`), 1);
		});
	});

	describe("the activity log", () => {
		it("records a schedule made, paused and deleted, with its id and owner, never its prompt or title", async () => {
			const id = (await create("ana")).body.schedule.id;
			assert.strictEqual((await call("ana", "PATCH", `/api/schedules/${id}`, { enabled: false })).status, 200);
			// Paused already: no second event. Resumed: none either.
			await call("ana", "PATCH", `/api/schedules/${id}`, { enabled: false, title: "Renamed" });
			await call("ana", "PATCH", `/api/schedules/${id}`, { enabled: true });
			assert.strictEqual((await call("ana", "DELETE", `/api/schedules/${id}`)).status, 200);

			const events = await eventsOf(id);
			assert.deepStrictEqual(
				events.map((event) => event.action),
				["schedule.created", "schedule.paused", "schedule.deleted"],
			);
			for (const event of events) assert.deepInclude(event, { actor_id: who.ana, actor_email: emailOf("ana"), target: who.ana });
			assert.deepStrictEqual(events[1]!.after, { schedule: id, by: "person" });
			const text = JSON.stringify(events);
			for (const secret of [PROMPT, TITLE, "Nightjar", "Renamed"]) assert.notInclude(text, secret);
		});

		it("records a schedule made in the chat, and one Ponder paused, with the reason's kind only", async () => {
			const made = await createFromChat("bob");
			assert.isTrue(made._tag === "Success");
			const fromChatId = made._tag === "Success" ? made.success.id : "";
			assert.deepStrictEqual(
				(await eventsOf(fromChatId)).map((event) => [event.action, event.target]),
				[["schedule.created", who.bob]],
			);

			const id = await dueSchedule("bob", "lab/removed-model");
			await run(Run.startDueSchedules);
			const [paused] = await eventsOf(id);
			assert.deepInclude(paused, { action: "schedule.paused", target: who.bob, after: { schedule: id, by: "ponder", reason: "model" } });
			assert.notInclude(JSON.stringify(paused), PROMPT);
		});
	});

	describe("spend on scheduled runs", () => {
		const day = () => new Date().toISOString().slice(0, 10);
		const insertRun = (id: string, functionId: string, costUsd: number, finishReason = "stop") =>
			runPromise(
				Runs.Runs.use((runs) =>
					runs.insert({
						id: `${id}-${tag}`,
						parentId: null,
						threadId: `thread-${id}-${tag}`,
						user: who.bob,
						functionId,
						model: "openai/gpt-6-luna",
						steps: 1,
						inputTokens: 10,
						outputTokens: 10,
						cachedTokens: 0,
						costUsd,
						durationMs: 100,
						toolCalls: [],
						finishReason,
					}),
				),
			);

		it("starts a scheduled run marked as scheduled; a chat's run has no mark, as before", async () => {
			const id = await dueSchedule("ana");
			const started = workflow.turns.length;
			await run(Run.startDueSchedules);
			assert.lengthOf(await runsOf(id), 1);
			assert.strictEqual(workflow.turns[started]!.turn.functionId, Schedules.SCHEDULED_FUNCTION_ID);
			assert.strictEqual(Schedules.SCHEDULED_FUNCTION_ID, "scheduled-chat");
		});

		it("records a scheduled model call under its own function id", async () => {
			const usage = { model: "openai/gpt-6-luna", inputTokens: 5, outputTokens: 5, cachedTokens: 0, costUsd: 0.001, toolCalls: [], finishReason: "stop" };
			await runPromise(
				Effect.gen(function* () {
					const calls = yield* ModelCalls.ModelCalls;
					const scheduled = yield* calls.record(`call-sched-${tag}`, { threadId: `t-${tag}`, user: who.bob, model: usage.model, functionId: "scheduled-chat" });
					yield* scheduled.finish(usage, { stopped: false });
					const chat = yield* calls.record(`call-chat-${tag}`, { threadId: `t-${tag}`, user: who.bob, model: usage.model });
					yield* chat.finish(usage, { stopped: false });
				}),
			);
			const rows = await database((sql) => sql<{ id: string; function_id: string }>`select id, function_id from runs where id like ${`call-%-${tag}`} order by id`);
			assert.deepStrictEqual(rows, [
				{ id: `call-chat-${tag}`, function_id: "chat" },
				{ id: `call-sched-${tag}`, function_id: "scheduled-chat" },
			]);
			await database((sql) => sql`delete from runs where id like ${`call-%-${tag}`}`);
		});

		it("charges scheduled runs as replies, and /admin shows them apart from chats", async () => {
			await settings((service) => service.update({ defaultDailyCredits: 1000, creditsPerUsd: 1000 }, "test-admin"));
			await insertRun("chat-1", "chat", 0.004);
			await insertRun("chat-2", "chat", 0.001, "tool-calls");
			await insertRun("sched-1", "scheduled-chat", 0.002);
			await insertRun("sched-2", "scheduled-chat", 0.003);

			const status = await runPromise(Credits.Credits.use((credits) => credits.status(who.bob)));
			assert.strictEqual(status.used, 10);
			const replies = await database(
				(sql) => sql<{ id: string; is_reply: boolean }>`select id, is_reply from charged_runs where "user" = ${who.bob} order by id`,
			);
			assert.deepStrictEqual(
				replies.map((row) => [row.id, row.is_reply]),
				[
					[`chat-1-${tag}`, true],
					[`chat-2-${tag}`, false],
					[`sched-1-${tag}`, true],
					[`sched-2-${tag}`, true],
				],
			);

			const overview = await runPromise(AdminReports.AdminReports.use((reports) => reports.overview(7)));
			assert.deepStrictEqual(overview.bySource, { chats: { credits: 5, replies: 1 }, schedules: { credits: 5, replies: 2 } });
			assert.deepInclude(overview.days.at(-1), { date: day(), credits: 10, replies: 3 });
			assert.notInclude(JSON.stringify(overview), PROMPT);
		});
	});
});
