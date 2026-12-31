/**
 * A reply's start, Stop and delete when they race (replies.ts): the thread's lock keeps
 * one run tracked, and Stop reaching it once. On a real Postgres (TEST_DATABASE_URL,
 * vitest.config.ts), in a schema of its own, which the last test drops. Workflow's runtime
 * is the fake: it hands out run ids, and records each cancel. The rest is the app's layer,
 * with memory, Python and OpenRouter off.
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage, UIMessageChunk } from "ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { WorkflowReadableStream } from "workflow/api";
import type { ChatTurn } from "./chat.ts";
import type { RunStatus } from "./WorkflowRuns.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_replies_${tag}`;
const base = process.env.TEST_DATABASE_URL;

// The app's layer reads the process's environment when it is built (config.ts).
if (base) {
	Object.assign(process.env, {
		DATABASE_URL: `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`,
		BETTER_AUTH_SECRET: "test-secret-for-the-replies-0123456789abcdef",
		PONDER_MEMORY: "off",
		PONDER_PYTHON: "off",
		OPENROUTER_API_KEY: "sk-or-v1-test",
		// Nothing answers here: the title and the models list fail at once, and are logged.
		OPENROUTER_BASE_URL: "http://127.0.0.1:9/api",
	});
}

const AppLayer = await import("../runtime/layer.ts");
const Replies = await import("./replies.ts");
const ThreadRuns = await import("./runs.ts");
const WorkflowRuns = await import("./WorkflowRuns.ts");
const Threads = await import("../threads/Threads.ts");
const Sandbox = await import("../python/pyodide.ts");
const Reply = await import("./reply.ts");
const Settings = await import("../settings/Settings.ts");
const { THREAD_CHANGED } = await import("../../shared/replies.ts");

/**
 * Workflow's runtime: run ids in the order the runs start (ULIDs sort so), the runs it was
 * asked to cancel, a status per run ("running" when not set), and the runs whose stream
 * never ends, with a signal when one is read.
 */
const workflow = {
	started: [] as string[],
	/** What each run was started with, in the same order. */
	turns: [] as ChatTurn[],
	cancelled: [] as string[],
	status: new Map<string, RunStatus>(),
	endless: new Map<string, Deferred.Deferred<void>>(),
	/** What a run wrote: its text, held back from the first read until `gate` opens, and a signal when that read starts. */
	written: new Map<string, { text: string; gate?: Deferred.Deferred<void>; reading?: Deferred.Deferred<void> }>(),
};
const emptyStream = () =>
	Object.assign(new ReadableStream<ModelCallStreamPart>({ start: (controller) => controller.close() }), {
		getTailIndex: async () => -1,
	}) as WorkflowReadableStream<ModelCallStreamPart>;
const textStream = ({ text, gate, reading }: { text: string; gate?: Deferred.Deferred<void>; reading?: Deferred.Deferred<void> }) => {
	const parts = [
		{ type: "text-start", id: "t" },
		{ type: "text-delta", id: "t", delta: text },
		{ type: "text-end", id: "t" },
	] as unknown as ModelCallStreamPart[];
	const stream = new ReadableStream<ModelCallStreamPart>({
		async start(controller) {
			if (reading) Deferred.doneUnsafe(reading, Exit.void);
			if (gate) await Effect.runPromise(Deferred.await(gate));
			for (const part of parts) controller.enqueue(part);
			controller.close();
		},
	});
	return Object.assign(stream, { getTailIndex: async () => parts.length - 1 }) as WorkflowReadableStream<ModelCallStreamPart>;
};
const endlessStream = () => Object.assign(new ReadableStream<ModelCallStreamPart>(), { getTailIndex: async () => 0 }) as WorkflowReadableStream<ModelCallStreamPart>;
const fakeWorkflow = Layer.succeed(
	WorkflowRuns.WorkflowRuns,
	WorkflowRuns.WorkflowRuns.of({
		start: (turn) =>
			Effect.sync(() => {
				workflow.turns.push(turn);
				const runId = `wrun_01KTEST${tag.toUpperCase().padEnd(8, "0")}${String(workflow.started.length).padStart(10, "0")}`;
				workflow.started.push(runId);
				return runId;
			}),
		status: (runId) => Effect.succeed(workflow.status.get(runId) ?? "running"),
		cancel: (runId) => Effect.sync(() => void workflow.cancelled.push(runId)),
		readable: (runId) =>
			Effect.sync(() => {
				const written = workflow.written.get(runId);
				// Only the first read waits for the gate: the rest read what the run wrote at once.
				if (written) {
					workflow.written.set(runId, { text: written.text });
					return textStream(written);
				}
				const reading = workflow.endless.get(runId);
				if (!reading) return emptyStream();
				Deferred.doneUnsafe(reading, Exit.void);
				return endlessStream();
			}),
		endStream: () => Effect.void,
	}),
);

const layer = AppLayer.layer;
/** Replies on the fake Workflow, the rest from the app's layer: a fresh one, since the app's layer has its own. One for each test, so its runs share one lock. */
const onFakeWorkflow = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provide(effect, Layer.fresh(Replies.layer).pipe(Layer.provide(fakeWorkflow)));

const owner = `test-owner-${tag}`;
const message = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
const answer = (id: string, text: string): UIMessage => ({ id, role: "assistant", parts: [{ type: "step-start" }, { type: "text", text, state: "done" }] });
const idsOf = (messages: UIMessage[]) => messages.map((saved) => saved.id);
/** The chunks of a reply's stream, read to its end. */
const chunksOf = (stream: ReadableStream<UIMessageChunk>) =>
	Effect.promise(async () => {
		const chunks: UIMessageChunk[] = [];
		for await (const chunk of stream) chunks.push(chunk);
		return chunks;
	});

describe.skipIf(!base)("replies that race", () => {
	afterAll(() =>
		Effect.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`drop schema if exists ${schema} cascade`);
			}).pipe(Effect.provide(layer)),
		),
	);

	it.layer(layer, { excludeTestServices: true })((it) => {
		it.effect("makes the tables", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
				const Runs = yield* Effect.promise(() => import("../telemetry/Runs.ts"));
				const Credits = yield* Effect.promise(() => import("../credits/Credits.ts"));
				const Settings = yield* Effect.promise(() => import("../settings/Settings.ts"));
				const ApprovalUses = yield* Effect.promise(() => import("./approval-uses.ts"));
				const PythonState = yield* Effect.promise(() => import("../python/state.ts"));
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				yield* Credits.Credits.use((credits) => credits.migrate);
				yield* ApprovalUses.ApprovalUses.use((uses) => uses.migrate);
				yield* PythonState.PythonState.use((states) => states.migrate);
				yield* Sandbox.Sandbox.use((sandbox) => sandbox.turnOff);
			}),
		);

		it.effect("a double submit leaves one run tracked: the second stops the first", () =>
			Effect.gen(function* () {
				const threadId = `thread-double-${tag}`;
				const replies = yield* Replies.Replies;
				const first = workflow.started.length;
				const [a, b] = yield* Effect.all(
					[replies.start({ threadId, owner, messages: [message("m1", "Hello")] }), replies.start({ threadId, owner, messages: [message("m1", "Hello")] })],
					{ concurrency: "unbounded" },
				);
				const [one, two] = workflow.started.slice(first);
				assert.deepStrictEqual([a.runId, b.runId].sort(), [one, two]);
				assert.deepStrictEqual(workflow.cancelled.slice(-1), [one]);
				const latest = Option.getOrThrow(yield* ThreadRuns.ThreadRuns.use((runs) => runs.latest(threadId)));
				assert.strictEqual(latest.runId, two);
				assert.isFalse(latest.finished);
			}).pipe(onFakeWorkflow),
		);

		it.effect("a reply's day is the day in the app's time zone", () =>
			Effect.gen(function* () {
				yield* Settings.Settings.use((settings) => settings.setTimezone("Pacific/Kiritimati", "test-admin"));
				const replies = yield* Replies.Replies;
				const threadId = `thread-zone-${tag}`;
				const { runId } = yield* replies.start({ threadId, owner, messages: [message("m1", "Hello")] });
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.finish(threadId, runId, "test-model"));
				const today = new Date().toLocaleDateString("en-US", { timeZone: "Pacific/Kiritimati", weekday: "short", year: "numeric", month: "short", day: "numeric" });
				assert.deepInclude(workflow.turns.at(-1), { today, timezone: "Pacific/Kiritimati" });
			}).pipe(Effect.ensuring(Effect.orDie(Settings.Settings.use((settings) => settings.setTimezone(Settings.DEFAULT_TIMEZONE, "test-admin")))), onFakeWorkflow),
		);

		it.effect("an answer that comes before the run saved its question waits for the save, and starts a run", () =>
			Effect.gen(function* () {
				const threadId = `thread-early-answer-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const runs = yield* ThreadRuns.ThreadRuns;
				const asking = yield* replies.start({ threadId, owner, messages: [message("m1", "Add a note")] });
				// The run asked, and its stream ended: the page shows the question and the person answers it.
				const question = (state: "approval-requested" | "approval-responded"): UIMessage => ({
					id: `msg-${asking.runId}`,
					role: "assistant",
					parts: [
						{
							type: "dynamic-tool",
							toolName: "connector_call",
							toolCallId: "c1",
							input: {},
							state,
							approval: state === "approval-requested" ? { id: "a1" } : { id: "a1", approved: false, reason: "The person denied this." },
						} as UIMessage["parts"][number],
					],
				});
				const first = workflow.started.length;
				const answer = yield* Effect.forkChild(replies.start({ threadId, owner, messages: [message("m1", "Add a note"), question("approval-responded")] }));
				// The run saves its reply a step after its stream ends (chat.ts).
				yield* Effect.sleep("300 millis");
				yield* threads.update(threadId, owner, [message("m1", "Add a note"), question("approval-requested")]);
				yield* runs.finish(threadId, asking.runId, "test-model");

				const answered = yield* Fiber.join(answer);
				assert.strictEqual(workflow.started.length, first + 1, "the answer starts a run");
				assert.strictEqual(answered.runId, workflow.started.at(-1));
			}).pipe(onFakeWorkflow),
		);

		it.effect("answers to questions start one run, and the same answers sent again start none", () =>
			Effect.gen(function* () {
				const threadId = `thread-questions-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const runs = yield* ThreadRuns.ThreadRuns;
				const asking = yield* replies.start({ threadId, owner, messages: [message("m1", "Plan a trip")] });
				const asked = (extra: object): UIMessage => ({
					id: `msg-${asking.runId}`,
					role: "assistant",
					parts: [{ type: "step-start" }, { type: "tool-ask_user", toolCallId: "c1", input: {}, ...extra } as unknown as UIMessage["parts"][number]],
				});
				yield* threads.update(threadId, owner, [message("m1", "Plan a trip"), asked({ state: "input-available" })]);
				yield* runs.finish(threadId, asking.runId, "test-model");
				const first = workflow.started.length;
				const messages = [message("m1", "Plan a trip"), asked({ state: "output-available", output: { answers: { days: 3 } } })];

				const answered = yield* replies.start({ threadId, owner, messages });
				yield* runs.finish(threadId, answered.runId, "test-model");
				const again = yield* replies.start({ threadId, owner, messages });
				assert.isFalse(answered.followed);
				assert.isTrue(again.followed);
				assert.strictEqual(workflow.started.length, first + 1);
				assert.include(JSON.stringify(yield* threads.load(threadId)), '"answers":{"days":3}');
			}).pipe(onFakeWorkflow),
		);

		it.effect("the save step of a run that a queued message replaced keeps that message", () =>
			Effect.gen(function* () {
				const threadId = `thread-queued-${tag}`;
				const owner = `test-queued-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const { runId } = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi")] });
				// The run's stream ended, so the page sends the queued message while the run's last step saves.
				const gate = Deferred.makeUnsafe<void>();
				const reading = Deferred.makeUnsafe<void>();
				workflow.written.set(runId, { text: "Hello", gate, reading });
				const step = yield* Effect.forkChild(Reply.saveRunReply(threadId, owner, runId, "test-model", {}).pipe(Effect.provide(fakeWorkflow)));
				yield* Deferred.await(reading);
				const queued = yield* Effect.forkChild(replies.start({ threadId, owner, messages: [message("u1", "Hi"), answer(`msg-${runId}`, "Hello"), message("u2", "And then?")] }));
				yield* Effect.sleep("200 millis");
				Deferred.doneUnsafe(gate, Exit.void);
				yield* Fiber.join(step);
				const next = yield* Fiber.join(queued);
				assert.isFalse(next.followed, "the queued message starts a run");
				assert.deepStrictEqual(idsOf(yield* threads.load(threadId)), ["u1", `msg-${runId}`, "u2"]);
				workflow.written.delete(runId);
			}).pipe(onFakeWorkflow),
		);

		it.effect("a message sent from a page that is behind starts nothing and deletes nothing", () =>
			Effect.gen(function* () {
				const threadId = `thread-behind-${tag}`;
				const owner = `test-behind-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const runs = yield* ThreadRuns.ThreadRuns;
				const first = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi")] });
				const a1 = answer(`msg-${first.runId}`, "Hello");
				yield* threads.update(threadId, owner, [message("u1", "Hi"), a1]);
				yield* runs.finish(threadId, first.runId, "test-model");
				// The laptop sends, and its reply is saved.
				const second = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi"), a1, message("u2", "From the laptop")] });
				const a2 = answer(`msg-${second.runId}`, "Hello, laptop");
				yield* threads.update(threadId, owner, [message("u1", "Hi"), a1, message("u2", "From the laptop"), a2]);
				yield* runs.finish(threadId, second.runId, "test-model");
				const saved = yield* threads.load(threadId);

				// The phone still shows the thread as it was before the laptop's message.
				const started = workflow.started.length;
				const phone = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi"), a1, message("u3", "From the phone")] });
				assert.isTrue(phone.followed);
				assert.strictEqual(workflow.started.length, started, "no run starts");
				assert.deepStrictEqual(yield* threads.load(threadId), saved);
				const chunks = yield* chunksOf(phone.stream);
				assert.deepInclude(chunks, { type: THREAD_CHANGED, data: { unsent: true }, transient: true });
				assert.strictEqual(chunks.at(-1)?.type, "finish");
			}).pipe(onFakeWorkflow),
		);

		it.effect("a second tab that never saw the reply being written does not stop it", () =>
			Effect.gen(function* () {
				const threadId = `thread-unseen-${tag}`;
				const owner = `test-unseen-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const runs = yield* ThreadRuns.ThreadRuns;
				// A reply failed before it wrote anything; both tabs show the person's message alone.
				const failed = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi")] });
				yield* runs.finish(threadId, failed.runId, "test-model", { failed: true });
				// The first tab retries, and the second tab sends while that reply is written.
				const retried = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi")] });
				const cancels = workflow.cancelled.length;
				const other = yield* replies.start({ threadId, owner, messages: [message("u1", "Hi"), message("u2", "From the other tab")] });
				assert.isTrue(other.followed);
				assert.strictEqual(workflow.cancelled.length, cancels, "the reply goes on");
				assert.strictEqual(Option.getOrThrow(yield* runs.active(threadId)).runId, retried.runId);
				assert.deepStrictEqual(idsOf(yield* threads.load(threadId)), ["u1"]);
			}).pipe(onFakeWorkflow),
		);

		it.effect("Stop and delete at the same time cancel the run once, and the thread is gone", () =>
			Effect.gen(function* () {
				const threadId = `thread-stop-delete-${tag}`;
				const replies = yield* Replies.Replies;
				const started = yield* replies.start({ threadId, owner, messages: [message("m1", "Hi")] });
				const cancels = workflow.cancelled.length;
				// Whichever takes the lock first cancels the run; the other finds none running.
				const [, deleted] = yield* Effect.all([replies.stop(threadId, owner), replies.remove(threadId, owner)], { concurrency: "unbounded" });
				assert.isTrue(deleted);
				assert.deepStrictEqual(workflow.cancelled.slice(cancels), [started.runId]);
				assert.isTrue(Option.isNone(yield* ThreadRuns.ThreadRuns.use((runs) => runs.latest(threadId))));
				assert.isTrue(Option.isNone(yield* Threads.Threads.use((threads) => threads.owner(threadId))));
			}).pipe(onFakeWorkflow),
		);

		it.effect("the trash stops a chat's reply, and a message sent to the chat after starts nothing", () =>
			Effect.gen(function* () {
				const threadId = `thread-trash-${tag}`;
				const owner = `test-trash-${tag}`;
				const replies = yield* Replies.Replies;
				const started = yield* replies.start({ threadId, owner, messages: [message("m1", "Hi")] });
				const cancels = workflow.cancelled.length;
				assert.isTrue(yield* replies.trash(threadId, owner));
				assert.deepStrictEqual(workflow.cancelled.slice(cancels), [started.runId]);
				const runs = workflow.started.length;
				const refused = yield* Effect.flip(replies.start({ threadId, owner, messages: [message("m1", "Hi"), message("m2", "From a page left open")] }));
				assert.strictEqual(refused._tag, "ThreadNotYours");
				assert.strictEqual(workflow.started.length, runs);
			}).pipe(onFakeWorkflow),
		);

		it.effect("emptying the trash deletes its chats for good, and no other chat", () =>
			Effect.gen(function* () {
				const owner = `test-empty-trash-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				for (const name of ["kept", "trashed"]) yield* threads.save(`thread-${name}-${tag}`, owner, [message("m1", name)]);
				yield* threads.trash(`thread-trashed-${tag}`, owner);
				assert.strictEqual(yield* replies.emptyTrash(owner), 1);
				assert.isTrue(Option.isNone(yield* threads.owner(`thread-trashed-${tag}`)));
				assert.deepStrictEqual(
					(yield* threads.list(owner)).map((thread) => thread.id),
					[`thread-kept-${tag}`],
				);
			}).pipe(onFakeWorkflow),
		);

		it.effect("the sweep deletes for good the chats in the trash for 30 days", () =>
			Effect.gen(function* () {
				const owner = `test-expired-${tag}`;
				const replies = yield* Replies.Replies;
				const threads = yield* Threads.Threads;
				const sql = yield* PgClient.PgClient;
				for (const name of ["expired", "recent"]) {
					yield* threads.save(`thread-${name}-${tag}`, owner, [message("m1", name)]);
					yield* threads.trash(`thread-${name}-${tag}`, owner);
				}
				yield* sql`update threads set deleted_at = now() - interval '30 days' where id = ${`thread-expired-${tag}`}`;
				yield* replies.removeExpired;
				assert.deepStrictEqual(
					(yield* threads.trashed(owner)).map((thread) => thread.id),
					[`thread-recent-${tag}`],
				);
			}).pipe(onFakeWorkflow),
		);

		it.effect("someone else's thread is not started, stopped or deleted", () =>
			Effect.gen(function* () {
				const threadId = `thread-other-${tag}`;
				const replies = yield* Replies.Replies;
				yield* replies.start({ threadId, owner, messages: [message("m1", "Mine")] });
				const cancels = workflow.cancelled.length;
				const refused = yield* Effect.flip(replies.start({ threadId, owner: "someone-else", messages: [message("m1", "Theirs")] }));
				assert.strictEqual(refused._tag, "ThreadNotYours");
				assert.isFalse(yield* replies.stop(threadId, "someone-else"));
				assert.isFalse(yield* replies.remove(threadId, "someone-else"));
				assert.strictEqual(workflow.cancelled.length, cancels);
				assert.isTrue(Option.isSome(yield* ThreadRuns.ThreadRuns.use((runs) => runs.active(threadId))));
			}).pipe(onFakeWorkflow),
		);

		it.effect("four replies started at once in four chats: one is refused", () =>
			Effect.gen(function* () {
				const replies = yield* Replies.Replies;
				const busy = `test-busy-${tag}`;
				const results = yield* Effect.all(
					[1, 2, 3, 4].map((chat) => Effect.exit(replies.start({ threadId: `thread-busy-${chat}-${tag}`, owner: busy, messages: [message("m1", "Hello")] }))),
					{ concurrency: "unbounded" },
				);
				const refused = results.filter(Exit.isFailure);
				assert.strictEqual(refused.length, 1);
				assert.strictEqual(Exit.findErrorOption(refused[0]!).pipe(Option.getOrThrow)._tag, "TooManyReplies");
			}).pipe(onFakeWorkflow),
		);

		it.effect("stopped calls whose cost is not known yet count as in flight", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const replies = yield* Replies.Replies;
				const stopper = `test-stopper-${tag}`;
				for (const call of [1, 2, 3]) {
					yield* sql`
						insert into runs (id, "user", function_id, model, steps, input_tokens, output_tokens, cached_tokens, cost_usd, duration_ms, finish_reason, created_at)
						values (${`${stopper}-${call}`}, ${stopper}, 'chat', 'test/model', 1, 0, 0, 0, null, 0, 'stopped', now())`;
				}
				const refused = yield* Effect.flip(replies.start({ threadId: `thread-stopper-${tag}`, owner: stopper, messages: [message("m1", "Hello")] }));
				assert.strictEqual(refused._tag, "TooManyReplies");
			}).pipe(onFakeWorkflow),
		);

		it.effect("a sweep stopped in the middle of saving a reply leaves its run for the next sweep", () =>
			Effect.gen(function* () {
				const threadId = `thread-sweep-stop-${tag}`;
				const replies = yield* Replies.Replies;
				const { runId } = yield* replies.start({ threadId, owner: `test-sweep-${tag}`, messages: [message("m1", "Hi")] });
				// The run failed without saving its reply, and its stream is still being read when the sweep stops (SIGTERM).
				workflow.status.set(runId, "failed");
				const reading = Deferred.makeUnsafe<void>();
				workflow.endless.set(runId, reading);
				const sweep = yield* Effect.forkChild(replies.finishEndedRuns);
				yield* Deferred.await(reading);
				yield* Fiber.interrupt(sweep);
				const latest = Option.getOrThrow(yield* ThreadRuns.ThreadRuns.use((runs) => runs.latest(threadId)));
				assert.strictEqual(latest.runId, runId);
				assert.isFalse(latest.finished, "the run was finished without its reply saved");
				workflow.status.delete(runId);
				workflow.endless.delete(runId);
			}).pipe(onFakeWorkflow),
		);

		it.effect("follow returns none when a finished run was pruned from the workflow store", () =>
			Effect.gen(function* () {
				const threadId = `thread-pruned-follow-${tag}`;
				const owner = `test-pruned-follow-${tag}`;
				const replies = yield* Replies.Replies;
				const runs = yield* ThreadRuns.ThreadRuns;
				const { runId } = yield* replies.start({ threadId, owner, messages: [message("m1", "Hi")] });
				yield* runs.finish(threadId, runId, "test-model");
				workflow.status.set(runId, "gone");
				const followed = yield* replies.follow(threadId, owner);
				assert.isTrue(Option.isNone(followed));
				workflow.status.delete(runId);
			}).pipe(onFakeWorkflow),
		);
	});
});
