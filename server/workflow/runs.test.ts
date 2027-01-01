/**
 * A reply's run, end to end at its edges:
 * - chat.ts, the workflow: its steps and the reply loop are fakes, so each way a run ends
 *   (saved, failed, out of credits, too long, a save that fails) can be told apart;
 * - WorkflowRuns.ts, on a fake of Workflow's runtime (workflow/api);
 * - reply.ts, the save of what the run wrote, on fakes of the thread, memory and the runs;
 * - runs.ts and approval-uses.ts on a real Postgres (TEST_DATABASE_URL, vitest.config.ts),
 *   in a schema of their own, which the last test drops.
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, assert, beforeEach, describe, it } from "@effect/vitest";
import type { UIMessage, UIMessageChunk } from "ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { vi } from "vitest";
import type { WorkflowReadableStream } from "workflow/api";
import { WorkflowRunNotFoundError } from "workflow/errors";
import * as PonderConfig from "../config.ts";
import * as Memory from "../memory.ts";
import * as Database from "../runtime/Database.ts";
import * as ModelCalls from "../telemetry/ModelCalls.ts";
import * as Threads from "../threads/Threads.ts";
import * as ApprovalUses from "./approval-uses.ts";
import { chatTurn, type ChatTurn } from "./chat.ts";
import { ContextOverLimitError } from "./context-guard.ts";
import { CreditsRanOutError } from "./model-call.ts";
import * as Reply from "./reply.ts";
import * as ThreadRuns from "./runs.ts";
import * as WorkflowRuns from "./WorkflowRuns.ts";
import type { ThreadContext } from "./thread-messages.ts";

/** What the fakes were asked, and how they answer. */
const fakes = vi.hoisted(() => ({
	asked: [] as unknown[][],
	/** The reply loop: throws this, when set. */
	loopThrows: undefined as unknown,
	endFails: false,
	saveFails: undefined as unknown,
	/** Workflow's runtime: each run's status, cancel and stream. */
	runs: new Map<string, { status?: () => Promise<string>; cancel?: () => Promise<void>; written?: unknown[]; writeFails?: boolean }>(),
	writable: undefined as unknown,
}));
const record = (name: string, ...args: unknown[]) => void fakes.asked.push([name, ...args]);

vi.mock("workflow", async (importOriginal) => {
	const workflow = await importOriginal<typeof import("workflow")>();
	return { ...workflow, getWorkflowMetadata: () => ({ workflowRunId: "wrun_CHAT" }), getWritable: () => fakes.writable };
});
vi.mock("workflow/api", () => ({
	start: async (workflow: { name: string }, args: unknown[]) => (record("start", workflow.name, args), { runId: "wrun_STARTED" }),
	getRun: (runId: string) => {
		const run = fakes.runs.get(runId) ?? {};
		return {
			get status() {
				return run.status ? run.status() : Promise.resolve("running");
			},
			cancel: (options: unknown) => (record("cancel", runId, options), run.cancel ? run.cancel() : Promise.resolve()),
			getReadable: (options: unknown) => (record("getReadable", runId, options), new ReadableStream()),
			getWritable: () => {
				const written = (run.written ??= []);
				fakes.runs.set(runId, run);
				return new WritableStream({
					write: (part) => {
						if (run.writeFails) throw new Error("stream gone");
						written.push(part);
					},
					close: () => void written.push("closed"),
				});
			},
		};
	},
}));
vi.mock("./steps.ts", () => ({
	turnContextStep: async (_writable: unknown, turn: ChatTurn, options: unknown) => {
		record("turnContextStep", turn.threadId, options);
		const context: ThreadContext = { messages: [{ role: "user", content: "hi" }], estimate: { text: 1, media: 0 }, ratio: 1.6, window: 128_000 };
		return {
			memory: { guidance: "", recalled: "likes tea" },
			skills: [],
			workspace: turn.workspaceId ? { excerpts: "<excerpts/>" } : null,
			context,
			system: "You are Ponder.",
			connectors: "",
			toolsTurn: { threadId: turn.threadId },
			tools: { specs: [], tokens: 3, approvable: [] },
		};
	},
	compactStep: async () => ({ kind: "unchanged" }),
	endReplyStream: async (_writable: unknown, error?: string) => {
		record("endReplyStream", error);
		if (fakes.endFails) throw new Error("stream closed already");
	},
	saveReplyStep: async (...args: unknown[]) => {
		record("saveReplyStep", ...args);
		if (fakes.saveFails) throw fakes.saveFails;
	},
	finishRunStep: async (...args: unknown[]) => {
		record("finishRunStep", ...args);
	},
}));
vi.mock("./loop.ts", () => ({
	runReply: async (reply: { call: unknown; messages: unknown; maxSteps: number; tools: { tokens: number } }) => {
		record("runReply", reply.call, reply.messages, reply.maxSteps, reply.tools.tokens);
		if (fakes.loopThrows) throw fakes.loopThrows;
	},
}));

beforeEach(() => {
	fakes.asked.length = 0;
	fakes.loopThrows = undefined;
	fakes.endFails = false;
	fakes.saveFails = undefined;
	fakes.runs.clear();
	fakes.writable = new WritableStream();
});

const asked = (name: string) => fakes.asked.filter((each) => each[0] === name).map((each) => each.slice(1));
const turn: ChatTurn = {
	threadId: "t1",
	owner: "p1",
	model: { id: "test/model", name: "Test Model" },
	python: false,
	today: "2026-12-06",
	maxSteps: 8,
	continued: null,
	web: "search",
};

describe("chatTurn", () => {
	it("reads the turn's context, runs the reply, ends its stream and saves it", async () => {
		await chatTurn(turn);
		assert.deepStrictEqual(asked("turnContextStep"), [["t1", { modelId: "test/model", keepReasoningOf: undefined }]]);
		assert.deepStrictEqual(asked("runReply"), [
			[{ runId: "wrun_CHAT", threadId: "t1", owner: "p1", modelId: "test/model", instructions: "You are Ponder." }, [{ role: "user", content: "hi" }], 8, 3],
		]);
		assert.deepStrictEqual(asked("endReplyStream"), [[undefined]]);
		assert.deepStrictEqual(asked("saveReplyStep"), [["t1", "p1", "wrun_CHAT", "test/model", false, null]]);
		assert.deepStrictEqual(asked("finishRunStep"), []);
	});

	it("sends deep research to its own model, in one call, and a carried-on reply to the model that answered it", async () => {
		await chatTurn({ ...turn, web: "research", workspaceId: "w1", functionId: "scheduled-chat" });
		const [research] = asked("runReply");
		assert.deepStrictEqual(research?.[0], {
			runId: "wrun_CHAT",
			threadId: "t1",
			owner: "p1",
			modelId: "perplexity/sonar-deep-research",
			instructions: "You are Ponder.",
			research: true,
			functionId: "scheduled-chat",
		});
		assert.strictEqual(research?.[2], 1);

		fakes.asked.length = 0;
		const continued = { messageId: "m5", baseParts: 3 };
		await chatTurn({ ...turn, continued, answeredBy: "anthropic/claude" });
		assert.deepStrictEqual(asked("turnContextStep"), [["t1", { modelId: "test/model", keepReasoningOf: "m5" }]]);
		assert.strictEqual((asked("runReply")[0]?.[0] as { modelId: string } | undefined)?.modelId, "anthropic/claude");
		assert.deepStrictEqual(asked("saveReplyStep"), [["t1", "p1", "wrun_CHAT", "test/model", false, continued]]);
	});

	it("ends a failed run's stream with words for the page, saves it as failed, and fails", async () => {
		const cases: [unknown, Partial<ChatTurn>, string][] = [
			[new Error("provider down"), {}, "Test Model could not finish this reply. Retry, or choose another model."],
			[new Error("provider down"), { web: "research" }, "Deep research could not finish. Retry, or ask without it."],
			[new ContextOverLimitError("This message is too long for Test Model."), {}, "This message is too long for Test Model."],
			[new CreditsRanOutError(), {}, "You have used today's credits, so this reply stopped here."],
		];
		for (const [error, change, message] of cases) {
			fakes.asked.length = 0;
			fakes.loopThrows = error;
			const failed = await chatTurn({ ...turn, ...change }).then(
				() => undefined,
				(thrown: unknown) => thrown,
			);
			assert.strictEqual(failed, error);
			assert.deepStrictEqual(asked("endReplyStream"), [[message]]);
			assert.strictEqual(asked("saveReplyStep")[0]?.[4], true);
		}
	});

	it("saves what was written as failed when the stream could not be ended", async () => {
		fakes.endFails = true;
		await chatTurn(turn);
		assert.strictEqual(asked("saveReplyStep")[0]?.[4], true);
	});

	it("marks the run finished when its save fails, and fails with the run's own failure first", async () => {
		const saving = new Error("save failed");
		fakes.saveFails = saving;
		const failed = await chatTurn(turn).then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		assert.strictEqual(failed, saving);
		assert.deepStrictEqual(asked("finishRunStep"), [["t1", "wrun_CHAT", "test/model", null]]);

		const model = new Error("model failed");
		fakes.loopThrows = model;
		assert.strictEqual(
			await chatTurn(turn).then(
				() => undefined,
				(thrown: unknown) => thrown,
			),
			model,
		);
	});
});

const runsOf = WorkflowRuns.WorkflowRuns;

describe("WorkflowRuns", () => {
	it.effect("starts a reply's run with the chat workflow, and gives its id", () =>
		Effect.gen(function* () {
			const runId = yield* runsOf.use((runs) => runs.start(turn));
			assert.strictEqual(runId, "wrun_STARTED");
			assert.deepStrictEqual(asked("start"), [["chatTurn", [turn]]]);
		}).pipe(Effect.provide(WorkflowRuns.layer)),
	);

	it.effect('gives a run\'s status, "gone" for a run the runtime does not have, and dies on another failure', () =>
		Effect.gen(function* () {
			const runs = yield* runsOf;
			fakes.runs.set("wrun_done", { status: async () => "completed" });
			fakes.runs.set("wrun_gone", { status: () => Promise.reject(new WorkflowRunNotFoundError("wrun_gone")) });
			fakes.runs.set("wrun_broken", { status: () => Promise.reject(new Error("world down")) });
			assert.strictEqual(yield* runs.status("wrun_done"), "completed");
			assert.strictEqual(yield* runs.status("wrun_gone"), "gone");
			const broken = yield* Effect.exit(runs.status("wrun_broken"));
			assert.isTrue(Exit.isFailure(broken));
			assert.match(String(Exit.isFailure(broken) ? broken.cause : ""), /world down/);
		}).pipe(Effect.provide(WorkflowRuns.layer)),
	);

	it.effect("cancels a run with the reason, and fails with WorkflowFailed when it can't", () =>
		Effect.gen(function* () {
			const runs = yield* runsOf;
			yield* runs.cancel("wrun_1", "Stopped by the person");
			assert.deepStrictEqual(asked("cancel"), [["wrun_1", { cancelReason: "Stopped by the person" }]]);
			const cause = new Error("no such run");
			fakes.runs.set("wrun_2", { cancel: () => Promise.reject(cause) });
			const failed = yield* runs.cancel("wrun_2", "x").pipe(Effect.flip);
			assert.deepStrictEqual([failed.operation, failed.runId, failed.cause], ["cancel", "wrun_2", cause]);
			assert.strictEqual(failed.message, "Workflow could not cancel run wrun_2.");
		}).pipe(Effect.provide(WorkflowRuns.layer)),
	);

	it.effect("reads a run's stream from its first chunk", () =>
		Effect.gen(function* () {
			const readable = yield* runsOf.use((runs) => runs.readable("wrun_3"));
			assert.instanceOf(readable, ReadableStream);
			assert.deepStrictEqual(asked("getReadable"), [["wrun_3", { startIndex: 0 }]]);
		}).pipe(Effect.provide(WorkflowRuns.layer)),
	);

	it.effect("ends a run's stream, with the error first, and fails with WorkflowFailed when it can't", () =>
		Effect.gen(function* () {
			const runs = yield* runsOf;
			yield* runs.endStream("wrun_4", "The model failed.");
			assert.deepStrictEqual(fakes.runs.get("wrun_4")?.written, [{ type: "error", error: "The model failed." }, "closed"]);
			yield* runs.endStream("wrun_5");
			assert.deepStrictEqual(fakes.runs.get("wrun_5")?.written, ["closed"]);
			fakes.runs.set("wrun_6", { writeFails: true });
			const failed = yield* runs.endStream("wrun_6", "x").pipe(Effect.flip);
			assert.strictEqual(failed.message, "Workflow could not end the stream of run wrun_6.");
		}).pipe(Effect.provide(WorkflowRuns.layer)),
	);
});

/** The parts a run wrote: one text, and, when `open`, a stream that never ends, as a cancelled run's. */
function written(text: string, { open = false } = {}) {
	const parts = [
		{ type: "text-start", id: "t" },
		{ type: "text-delta", id: "t", text },
		{ type: "text-end", id: "t" },
	] as unknown as ModelCallStreamPart[];
	const stream = new ReadableStream<ModelCallStreamPart>({
		start(controller) {
			for (const part of parts) controller.enqueue(part);
			if (!open) controller.close();
		},
	});
	return Object.assign(stream, { getTailIndex: async () => parts.length - 1 }) as WorkflowReadableStream<ModelCallStreamPart>;
}
const empty = () =>
	Object.assign(new ReadableStream<ModelCallStreamPart>({ start: (controller) => controller.close() }), {
		getTailIndex: async () => -1,
	}) as WorkflowReadableStream<ModelCallStreamPart>;

/** reply.ts's world: the thread, what each run wrote, and what was saved, finished and remembered. */
function replyWorld({
	messages = [] as UIMessage[],
	streams = {} as Record<string, () => WorkflowReadableStream<ModelCallStreamPart>>,
	schedule = false,
	updated = true,
	superseded = false,
	settleFails = false,
} = {}) {
	const saved: UIMessage[][] = [];
	const finished: unknown[][] = [];
	const remembered: UIMessage[][] = [];
	const logs: string[] = [];
	const threads = Threads.Threads.of({
		load: () => Effect.sync(() => structuredClone(messages)),
		update: (_id: string, _owner: string, next: UIMessage[]) => Effect.sync(() => (saved.push(next), updated)),
		scheduleOf: () => Effect.succeed(schedule ? Option.some("s1") : Option.none()),
	} as unknown as Threads.Threads["Service"]);
	const memory = Memory.Memory.of({ rememberTurn: (_ctx: unknown, next: UIMessage[]) => Effect.sync(() => void remembered.push(next)) } as unknown as Memory.Memory["Service"]);
	const runs = ThreadRuns.ThreadRuns.of({
		finish: (...args: unknown[]) => Effect.sync(() => void finished.push(args)),
		superseded: () => Effect.succeed(superseded),
		withLock: <A, E, R>(_threadId: string, work: Effect.Effect<A, E, R>) => work,
	} as unknown as ThreadRuns.ThreadRuns["Service"]);
	const calls = ModelCalls.ModelCalls.of({ settle: () => (settleFails ? Effect.die(new Error("settle failed")) : Effect.void) } as unknown as ModelCalls.ModelCalls["Service"]);
	const workflow = WorkflowRuns.WorkflowRuns.of({
		start: () => Effect.die("unused"),
		status: () => Effect.die("unused"),
		cancel: () => Effect.die("unused"),
		readable: (runId) => Effect.sync(() => (streams[runId] ?? empty)()),
		endStream: () => Effect.die("unused"),
	});
	const logger = Logger.make(({ message }) => logs.push((Array.isArray(message) ? message : [message]).map(String).join(" ")));
	const layer = Layer.mergeAll(
		Layer.succeed(Threads.Threads, threads),
		Layer.succeed(Memory.Memory, memory),
		Layer.succeed(ThreadRuns.ThreadRuns, runs),
		Layer.succeed(ModelCalls.ModelCalls, calls),
		Layer.succeed(WorkflowRuns.WorkflowRuns, workflow),
		Logger.layer([logger]),
	);
	return { saved, finished, remembered, logs, layer };
}

const person = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
const textOf = (message: UIMessage | undefined) => message?.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
const chunksOf = (stream: ReadableStream<UIMessageChunk>) =>
	Effect.promise(async () => {
		const chunks: UIMessageChunk[] = [];
		for await (const chunk of stream) chunks.push(chunk);
		return chunks;
	});

describe("the reply's stream and save (reply.ts)", () => {
	it.effect("gives the run's stream as UI chunks, with the reply's id and model, up to the tail when asked", () => {
		const world = replyWorld({ streams: { wrun_a: () => written("Hello"), wrun_open: () => written("Stopped", { open: true }) } });
		return Effect.gen(function* () {
			const chunks = yield* chunksOf(yield* Reply.replyStream("wrun_a", "test/model"));
			const start = chunks.find((chunk) => chunk.type === "start");
			assert.deepStrictEqual(start, { type: "start", messageId: "msg-wrun_a", messageMetadata: { model: "test/model" } });
			assert.isTrue(chunks.some((chunk) => chunk.type === "text-delta" && chunk.delta === "Hello"));
			// A cancelled run never ends its stream: it is read up to what it had written.
			const cut = yield* chunksOf(yield* Reply.replyStream("wrun_open", "test/model", { untilTail: true, continued: { messageId: "m9", baseParts: 0 } }));
			assert.strictEqual((cut.find((chunk) => chunk.type === "start") as { messageId?: string } | undefined)?.messageId, "m9");
			assert.isTrue(cut.some((chunk) => chunk.type === "text-delta"));
			// Skips the chunks the page has, and an empty run gives no reply.
			const later = yield* chunksOf(yield* Reply.replyStream("wrun_a", "test/model", { uiStartIndex: 100 }));
			assert.deepStrictEqual(later, []);
			assert.strictEqual(Reply.messageIdFor("wrun_x"), "msg-wrun_x");
		}).pipe(Effect.provide(world.layer));
	});

	it.effect("saves the reply after the person's message, remembers the turn, and marks the run finished", () => {
		const world = replyWorld({ messages: [person("u1", "Hi")], streams: { wrun_a: () => written("Hello there") } });
		return Effect.gen(function* () {
			yield* Reply.saveReply("t1", "p1", "wrun_a", "test/model");
			const [thread] = world.saved;
			assert.deepStrictEqual(
				thread?.map((message) => message.id),
				["u1", "msg-wrun_a"],
			);
			assert.strictEqual(textOf(thread?.[1]), "Hello there");
			assert.lengthOf(world.remembered, 1);
			assert.deepStrictEqual(world.finished, [["t1", "wrun_a", "test/model", { cancelled: false, failed: false, continued: null }]]);
		}).pipe(Effect.provide(world.layer));
	});

	it.effect("replaces a reply saved before, and remembers nothing of a Schedule's chat or a deleted thread", () =>
		Effect.gen(function* () {
			const before: UIMessage = { id: "msg-wrun_a", role: "assistant", parts: [{ type: "text", text: "old" }] };
			const schedule = replyWorld({ messages: [person("u1", "Hi"), before], streams: { wrun_a: () => written("new") }, schedule: true });
			yield* Reply.saveReply("t1", "p1", "wrun_a", "test/model", { cancelled: true }).pipe(Effect.provide(schedule.layer));
			assert.deepStrictEqual(
				schedule.saved[0]?.map((message) => message.id),
				["u1", "msg-wrun_a"],
			);
			assert.strictEqual(textOf(schedule.saved[0]?.[1]), "new");
			assert.lengthOf(schedule.remembered, 0);
			assert.deepStrictEqual(schedule.finished[0]?.[3], { cancelled: true, failed: false, continued: null });

			const deleted = replyWorld({ messages: [person("u1", "Hi")], streams: { wrun_a: () => written("x") }, updated: false });
			yield* Reply.saveReply("t1", "p1", "wrun_a", "test/model", { failed: true }).pipe(Effect.provide(deleted.layer));
			assert.lengthOf(deleted.saved, 1);
			assert.lengthOf(deleted.remembered, 0);
			assert.deepStrictEqual(deleted.finished[0]?.[3], { cancelled: false, failed: true, continued: null });
		}),
	);

	it.effect("carries on the reply an approval answered, from the parts it had before the run", () => {
		const asking: UIMessage = {
			id: "m1",
			role: "assistant",
			parts: [{ type: "step-start" }, { type: "text", text: "Before. ", state: "done" }, { type: "text", text: "Dropped.", state: "done" }],
		};
		const world = replyWorld({ messages: [person("u1", "Do it"), asking], streams: { wrun_b: () => written("After.") } });
		return Effect.gen(function* () {
			const continued = { messageId: "m1", baseParts: 2 };
			yield* Reply.saveReply("t1", "p1", "wrun_b", "test/model", { continued });
			const reply = world.saved[0]?.[1];
			assert.strictEqual(reply?.id, "m1");
			assert.include(textOf(reply), "Before.");
			assert.include(textOf(reply), "After.");
			assert.notInclude(textOf(reply), "Dropped.");
			assert.deepStrictEqual(world.finished[0]?.[3], { cancelled: false, failed: false, continued });
		}).pipe(Effect.provide(world.layer));
	});

	it.effect("saves nothing for a run that wrote nothing, and still marks it finished", () => {
		const world = replyWorld({ messages: [person("u1", "Hi")] });
		return Effect.gen(function* () {
			yield* Reply.saveReply("t1", "p1", "wrun_empty", "test/model");
			assert.lengthOf(world.saved, 0);
			assert.lengthOf(world.finished, 1);
		}).pipe(Effect.provide(world.layer));
	});

	it.effect("the run's last step saves its reply, unless a newer run or Stop replaced it", () =>
		Effect.gen(function* () {
			const current = replyWorld({ messages: [person("u1", "Hi")], streams: { wrun_a: () => written("Hi") }, settleFails: true });
			yield* Reply.saveRunReply("t1", "p1", "wrun_a", "test/model", {}).pipe(Effect.provide(current.layer));
			assert.lengthOf(current.saved, 1);
			assert.isTrue(current.logs.some((line) => line.includes("could not settle the model calls of run wrun_a")));

			const replaced = replyWorld({ messages: [person("u1", "Hi")], streams: { wrun_a: () => written("Hi") }, superseded: true });
			yield* Reply.saveRunReply("t1", "p1", "wrun_a", "test/model", {}).pipe(Effect.provide(replaced.layer));
			assert.lengthOf(replaced.saved, 0);
			assert.lengthOf(replaced.finished, 0);
			assert.isTrue(replaced.logs.some((line) => line.includes("was replaced or stopped")));
		}),
	);

	it.effect("a run whose save failed is marked finished and failed", () => {
		const world = replyWorld();
		return Effect.gen(function* () {
			const continued = { messageId: "m1", baseParts: 1 };
			yield* Reply.finishFailedRun("t1", "wrun_c", "test/model", continued);
			assert.deepStrictEqual(world.finished, [["t1", "wrun_c", "test/model", { failed: true, continued }]]);
		}).pipe(Effect.provide(world.layer));
	});

	it.effect("an interrupted settle stays an interruption", () => {
		const world = replyWorld();
		const calls = ModelCalls.ModelCalls.of({ settle: () => Effect.interrupt } as unknown as ModelCalls.ModelCalls["Service"]);
		return Effect.gen(function* () {
			const exit = yield* Effect.exit(Reply.finishFailedRun("t1", "wrun_d", "test/model", null));
			assert.isTrue(Exit.hasInterrupts(exit));
			assert.lengthOf(world.finished, 0);
		}).pipe(Effect.provide(Layer.merge(world.layer, Layer.succeed(ModelCalls.ModelCalls, calls))));
	});
});

const base = process.env.TEST_DATABASE_URL;
const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_runs_${tag}`;
const url = base ? `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}` : "";
const database = Database.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({ DATABASE_URL: url })));
const dbLayer = Layer.mergeAll(ThreadRuns.layer, ApprovalUses.layer).pipe(Layer.provideMerge(database));

/** Run ids sort in the order the runs started, as ULIDs do. */
const run = (n: number) => `wrun_01${tag.toUpperCase()}${String(n).padStart(6, "0")}`;
const thread = (name: string) => `t-${tag}-${name}`;

describe.skipIf(!base)("ThreadRuns and ApprovalUses on Postgres", () => {
	afterAll(() =>
		Effect.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`drop schema if exists ${schema} cascade`);
			}).pipe(Effect.provide(database)),
		),
	);

	it.layer(dbLayer, { excludeTestServices: true })((it) => {
		it.effect("makes the tables, twice over", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql`create table threads (id text primary key, owner text not null)`;
				yield* sql`create table runs ("user" text, finish_reason text, cost_usd double precision, created_at timestamptz not null default now())`;
				for (let i = 0; i < 2; i++) {
					yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
					yield* ApprovalUses.ApprovalUses.use((uses) => uses.migrate);
				}
			}),
		);

		it.effect("tracks a thread's latest run, by the thread or by the run, and only ever moves to a newer one", () =>
			Effect.gen(function* () {
				const runs = yield* ThreadRuns.ThreadRuns;
				const id = thread("latest");
				assert.isTrue(Option.isNone(yield* runs.latest(id)));
				assert.isFalse(yield* runs.superseded(id, run(1)));
				yield* runs.setActive(id, run(2), "test/model", { messageId: "m1", baseParts: 3 });
				yield* runs.setActive(id, run(1), "old/model");
				const active = Option.getOrThrow(yield* runs.active(id));
				assert.deepStrictEqual(active, {
					threadId: id,
					runId: run(2),
					model: "test/model",
					finished: false,
					cancelled: false,
					failed: false,
					continued: { messageId: "m1", baseParts: 3 },
				});
				assert.deepStrictEqual(Option.getOrThrow(yield* runs.latest(run(2))), active);
				assert.isTrue(Option.isNone(yield* runs.latest(run(1))));
				assert.isTrue(yield* runs.superseded(id, run(1)));
				assert.isFalse(yield* runs.superseded(id, run(2)));
				assert.isFalse(yield* runs.superseded(id, run(3)));
				assert.isTrue((yield* runs.unfinished).some((each) => each.threadId === id));
			}),
		);

		it.effect("marks a run finished, cancelled or failed, and never a newer run by an older one", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const runs = yield* ThreadRuns.ThreadRuns;
				const id = thread("finish");
				yield* sql`insert into threads (id, owner) values (${id}, ${`p-${tag}`})`;
				yield* runs.setActive(id, run(5), "test/model");
				yield* runs.finish(id, run(5), "test/model", { cancelled: true });
				assert.isTrue(Option.isNone(yield* runs.active(id)));
				const cancelled = Option.getOrThrow(yield* runs.latest(id));
				assert.deepStrictEqual([cancelled.finished, cancelled.cancelled, cancelled.failed, cancelled.continued], [true, true, false, null]);
				assert.isTrue(yield* runs.superseded(id, run(5)));

				// An older run that ends late changes nothing; a newer one that finishes before its row was written writes it.
				yield* runs.finish(id, run(4), "old/model", { failed: true });
				assert.strictEqual(Option.getOrThrow(yield* runs.latest(id)).runId, run(5));
				yield* runs.finish(id, run(6), "test/model", { failed: true, continued: { messageId: "m2", baseParts: 0 } });
				const failed = Option.getOrThrow(yield* runs.latest(id));
				assert.deepStrictEqual([failed.runId, failed.failed, failed.cancelled, failed.continued], [run(6), true, false, { messageId: "m2", baseParts: 0 }]);
				// The same run again: it is finished already.
				yield* runs.finish(id, run(6), "test/model");
				assert.isTrue(Option.getOrThrow(yield* runs.latest(id)).failed);

				// A deleted thread gets no row.
				const gone = thread("gone");
				yield* runs.finish(gone, run(1), "test/model");
				assert.isTrue(Option.isNone(yield* runs.latest(gone)));

				yield* runs.forget(id);
				assert.isTrue(Option.isNone(yield* runs.latest(id)));
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where thread_id = ${id}`, 0);
			}),
		);

		it.effect("records every run of a thread in thread_workflow_runs, not just the latest", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const runs = yield* ThreadRuns.ThreadRuns;
				const id = thread("all-runs");
				yield* sql`insert into threads (id, owner) values (${id}, ${`p-${tag}`})`;
				yield* runs.setActive(id, run(20), "test/model");
				yield* runs.finish(id, run(20), "test/model");
				yield* runs.setActive(id, run(21), "test/model");
				yield* runs.finish(id, run(21), "test/model");
				const rows = yield* sql<{ run_id: string }>`select run_id from thread_workflow_runs where thread_id = ${id} order by run_id`;
				assert.deepStrictEqual(
					rows.map((row) => row.run_id),
					[run(20), run(21)],
				);
				yield* runs.forget(id);
				assert.lengthOf(yield* sql`select 1 from thread_workflow_runs where thread_id = ${id}`, 0);
			}),
		);

		it.effect("counts the person's runs in other threads, and their stopped calls not yet charged", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const runs = yield* ThreadRuns.ThreadRuns;
				const owner = `p-${tag}-busy`;
				const [here, there, done] = [thread("here"), thread("there"), thread("done")];
				yield* sql`insert into threads (id, owner) values (${here}, ${owner}), (${there}, ${owner}), (${done}, ${owner})`;
				yield* runs.setActive(here, run(10), "m");
				yield* runs.setActive(there, run(11), "m");
				yield* runs.setActive(done, run(12), "m");
				yield* runs.finish(done, run(12), "m");
				assert.strictEqual(yield* runs.inFlight(owner, here), 1);
				yield* sql`insert into runs ("user", finish_reason, cost_usd) values (${owner}, 'stopped', null), (${owner}, 'stopped', 0.01), (${owner}, 'stop', null)`;
				assert.strictEqual(yield* runs.inFlight(owner, here), 2);
				assert.strictEqual(yield* runs.inFlight(`p-${tag}-nobody`, here), 0);
			}),
		);

		it.effect("runs one thread's work at a time, and other threads' alongside", () =>
			Effect.gen(function* () {
				const runs = yield* ThreadRuns.ThreadRuns;
				const order: string[] = [];
				const gate = yield* Deferred.make<void>();
				const first = yield* runs
					.withLock(
						"a",
						Effect.andThen(
							Effect.sync(() => order.push("a1")),
							Deferred.await(gate),
						),
					)
					.pipe(Effect.forkChild);
				yield* Effect.yieldNow;
				const second = yield* runs
					.withLock(
						"a",
						Effect.sync(() => order.push("a2")),
					)
					.pipe(Effect.forkChild);
				yield* runs.withLock(
					"b",
					Effect.sync(() => order.push("b1")),
				);
				yield* runs.withPersonLock(
					"p",
					Effect.sync(() => order.push("p1")),
				);
				assert.deepStrictEqual(order, ["a1", "b1", "p1"]);
				yield* Deferred.succeed(gate, undefined);
				yield* Fiber.join(first);
				yield* Fiber.join(second);
				assert.deepStrictEqual(order, ["a1", "b1", "p1", "a2"]);
			}),
		);

		it.effect("uses each approval once: all of a request's answers, or none", () =>
			Effect.gen(function* () {
				const uses = yield* ApprovalUses.ApprovalUses;
				const sql = yield* PgClient.PgClient;
				const id = thread("approvals");
				const a = { approvalId: "ap-a", toolCallId: "c-a", approved: true };
				const b = { approvalId: "ap-b", toolCallId: "c-b", approved: false };
				const c = { approvalId: "ap-c", toolCallId: "c-c", approved: true };
				assert.isTrue(yield* uses.use(id, [a]));
				// b is new but a was used: neither is recorded.
				assert.isFalse(yield* uses.use(id, [b, a]));
				const rows = (yield* sql`select approval_id, run_id from approval_uses where thread_id = ${id} order by approval_id`) as ReadonlyArray<{
					approval_id: string;
					run_id: string | null;
				}>;
				assert.deepStrictEqual(
					rows.map((row) => row.approval_id),
					["ap-a"],
				);

				yield* uses.usedBy(id, [a], "wrun_x");
				assert.isTrue(yield* uses.use(id, [b, c]));
				// The run for b and c could not start: they can be sent again. a has its run, so it stays.
				yield* uses.release(id, [a, b, c]);
				const left = (yield* sql`select approval_id, run_id from approval_uses where thread_id = ${id}`) as ReadonlyArray<{ approval_id: string; run_id: string | null }>;
				assert.deepStrictEqual(
					left.map((row) => [row.approval_id, row.run_id]),
					[["ap-a", "wrun_x"]],
				);
				assert.isTrue(yield* uses.use(id, [b]));

				yield* uses.forget(id);
				assert.lengthOf(yield* sql`select 1 from approval_uses where thread_id = ${id}`, 0);
			}),
		);
	});
});
