/**
 * /api/memory (routes.ts) on a fake Memory, through Hono as the app mounts it, with the
 * signed-in person set. The app's runtime is the fake's: route.ts runs each handler on it.
 *
 * Also the parts of memory's pipeline that memory.test.ts leaves out: the gated extractor
 * and the writer (extract.ts) on a fake model, the gate's run that can't be recorded
 * (decision-gate.ts), and the middleware's saves of one thread (middleware.ts).
 */
import { afterAll, assert, describe, it } from "@effect/vitest";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import { APICallError, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { ConnectionError, SqlError } from "effect/sql/SqlError";
import { Hono } from "hono";
import { vi } from "vitest";
import type { SignedIn } from "../auth/Auth.ts";
import type { SignedInEnv } from "../auth.ts";
import type { MemoryOverview } from "../memory.ts";
import * as PonderConfig from "../config.ts";
import * as OpenRouter from "../openrouter/OpenRouter.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Runs from "../telemetry/Runs.ts";
import { makeDecisionGate } from "./decision-gate.ts";
import { gatedExtractor, makeLlmExtractor, makeLlmWriter, quotedIn, readExtractPrompt, type ExtractInput, type GateVerdict } from "./extract.ts";
import { makeMemoryMiddleware } from "./middleware.ts";
import type { MemoryAdapter, MemoryTurn } from "./types.ts";

const app = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock("../runtime/runtime.ts", () => ({ runtime: () => app.runtime }));

const Memory = await import("../memory.ts");
const { memoryApi } = await import("./routes.ts");

type Call = [string, ...unknown[]];
const calls: Call[] = [];
const overview: MemoryOverview = { enabled: true, adapter: "postgres", memories: [], saves: [], prompt: "How it decides" };
const unused = Effect.die("unused");
const fake = Memory.Memory.of({
	forRun: () => unused,
	rememberTurn: () => unused,
	overview: (user) => Effect.sync(() => (calls.push(["overview", user]), overview)),
	update: (user, id, text) => Effect.sync(() => (calls.push(["update", user, id, text]), id === "m1")),
	forget: (user, id) => Effect.sync(() => (calls.push(["forget", user, id]), id === "m1")),
	undo: (user, saveId) => Effect.sync(() => (calls.push(["undo", user, saveId]), saveId === 7 ? Option.some([]) : Option.none())),
	threadSaves: () => unused,
	setup: unused,
});
const runtime = ManagedRuntime.make(Layer.succeed(Memory.Memory, fake));
app.runtime = runtime;
afterAll(() => runtime.dispose());

const server = new Hono<SignedInEnv>()
	.use(async (c, next) => {
		c.set("user", { id: "p1" } as unknown as SignedIn);
		await next();
	})
	.route("/api/memory", memoryApi);

const ask = async (method: string, path: string, body?: unknown, type = "application/json") => {
	calls.length = 0;
	const response = await server.request(path, { method, ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": type } }) });
	const answer: unknown = await response.json();
	return { status: response.status, answer };
};

describe("/api/memory", () => {
	it("gives the signed-in person's overview", async () => {
		assert.deepStrictEqual(await ask("GET", "/api/memory"), { status: 200, answer: overview });
		assert.deepStrictEqual(calls, [["overview", "p1"]]);
	});

	it("changes a memory's text, trimmed and cut to 1,000 characters, and answers 404 for one that is not theirs", async () => {
		assert.deepStrictEqual(await ask("PATCH", "/api/memory/m1", { text: `  ${"w".repeat(1_200)}  ` }), { status: 200, answer: { ok: true } });
		assert.deepStrictEqual(calls, [["update", "p1", "m1", "w".repeat(1_000)]]);
		assert.deepStrictEqual(await ask("PATCH", "/api/memory/m2", { text: "new" }), { status: 404, answer: { error: "Not found" } });
	});

	it("refuses a change with no text, or a body that is not JSON, before the memory is touched", async () => {
		for (const body of [{ text: "   " }, {}, { text: 3 }]) assert.deepStrictEqual(await ask("PATCH", "/api/memory/m1", body), { status: 400, answer: { error: "A memory needs some text." } });
		assert.deepStrictEqual(await ask("PATCH", "/api/memory/m1", "text=hi", "text/plain"), { status: 400, answer: { error: "Send the request body as JSON." } });
		assert.deepStrictEqual(await ask("PATCH", "/api/memory/m1", "{not json", "application/json"), { status: 400, answer: { error: "The request body is not valid JSON." } });
		assert.deepStrictEqual(calls, []);
	});

	it("forgets a memory of theirs, and answers 404 for another", async () => {
		assert.deepStrictEqual(await ask("DELETE", "/api/memory/m1"), { status: 200, answer: { ok: true } });
		assert.deepStrictEqual(calls, [["forget", "p1", "m1"]]);
		assert.deepStrictEqual(await ask("DELETE", "/api/memory/m9"), { status: 404, answer: { error: "Not found" } });
	});

	it("undoes a save by its number, and answers 404 for one that is gone, undone, or not a number", async () => {
		assert.deepStrictEqual(await ask("POST", "/api/memory/saves/7/undo"), { status: 200, answer: { ok: true, operations: [] } });
		assert.deepStrictEqual(calls, [["undo", "p1", 7]]);
		assert.deepStrictEqual(await ask("POST", "/api/memory/saves/8/undo"), { status: 404, answer: { error: "Not found, or undone already." } });
		for (const id of ["abc", "1.5", "99999999999999999999"]) {
			assert.deepStrictEqual(await ask("POST", `/api/memory/saves/${id}/undo`), { status: 404, answer: { error: "Not found" } }, id);
			assert.deepStrictEqual(calls, []);
		}
	});
});

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const input: ExtractInput = {
	scope: { threadId: "t1", userId: "p1" },
	turn: { user: "I work as a nurse in Pune.", assistant: "Noted." },
	existing: [{ id: "m1", kind: "fact", text: "Lives in Mumbai." }],
	forgotten: ["Has a cat."],
};

/** The writer on a model that answers with `answer`, or throws it. It keeps the prompts it was sent. */
function writerWith(answer: unknown) {
	const prompts: string[] = [];
	const models: string[] = [];
	const model = new MockLanguageModelV4({
		doGenerate: async (options) => {
			prompts.push(JSON.stringify(options.prompt));
			if (answer instanceof Error) throw answer;
			return { content: [{ type: "text", text: JSON.stringify(answer) }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] };
		},
	});
	const provider = ((id: string) => (models.push(id), model)) as unknown as OpenRouterProvider;
	const key = OpenRouterKey.OpenRouterKey.of({ key: Effect.succeed("k"), provider: Effect.succeed(provider), status: unused, check: () => unused, save: () => unused });
	const layer = Layer.mergeAll(PonderConfig.layerFromEnv({ PONDER_MEMORY_MODEL: "test/writer", PONDER_MEMORY_GATE_MODEL: "test/gate" }), Layer.succeed(OpenRouterKey.OpenRouterKey, key));
	return { prompts, models, layer };
}

const yes: GateVerdict = { save: true, reason: "Worth remembering (90% sure)", refuse: ["a secret"], model: "test/gate" };

describe("the memory writer", () => {
	it.effect("writes the operations from the turn, and drops the ones that miss what they need", () => {
		const { prompts, models, layer } = writerWith({
			summary: "Saved the job, moved the city",
			operations: [
				{ op: "add", id: "", kind: "fact", text: " Works as a nurse. ", quote: " work as a nurse ", reason: "said so" },
				{ op: "add", id: "", kind: "fact", text: "  ", quote: "", reason: "empty" },
				{ op: "update", id: "m1", kind: "fact", text: "Lives in Pune.", quote: "in Pune", reason: "moved" },
				{ op: "update", id: "m1", kind: "fact", text: "", quote: "", reason: "no text" },
				{ op: "update", id: "", kind: "fact", text: "No id", quote: "", reason: "no id" },
				{ op: "forget", id: "m2", kind: "fact", text: "", quote: "", reason: "asked" },
				{ op: "forget", id: "", kind: "fact", text: "", quote: "", reason: "no id" },
			],
		});
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter;
			const decision = yield* write({ ...input, gate: yes });
			assert.deepStrictEqual(decision, {
				summary: "Saved the job, moved the city",
				model: "test/writer",
				operations: [
					{ op: "add", kind: "fact", text: "Works as a nurse.", quote: "work as a nurse", reason: "said so" },
					{ op: "update", id: "m1", text: "Lives in Pune.", quote: "in Pune", reason: "moved" },
					{ op: "forget", id: "m2", reason: "asked" },
				],
			});
			assert.deepStrictEqual(models, ["test/writer"]);
			const [prompt] = prompts;
			for (const words of ["id m1 [fact]", "Forgotten, at the person's request", "Has a cat.", "The person said", 'Never save: [\\"a secret\\"]', "The gate said"]) assert.include(prompt, words);
		}).pipe(Effect.provide(layer));
	});

	it.effect("says when nothing is saved yet, and leaves out what the gate did not refuse", () => {
		const { prompts, layer } = writerWith({ summary: "Nothing", operations: [] });
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter;
			yield* write({ ...input, existing: [], forgotten: undefined, gate: { ...yes, refuse: [] } });
			assert.include(prompts[0], "(none yet)");
			assert.notInclude(prompts[0], "Never save: [");
			assert.notInclude(prompts[0], "Forgotten");
		}).pipe(Effect.provide(layer));
	});

	it.effect("fails with the model and the provider's status when the call fails", () => {
		const refused = new APICallError({ message: "rate limited", url: "https://x", requestBodyValues: {}, statusCode: 429, isRetryable: false });
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter.pipe(Effect.provide(writerWith(refused).layer));
			const failed = yield* write({ ...input, gate: yes }).pipe(Effect.flip);
			assert.strictEqual(failed._tag, "MemoryWriterFailed");
			assert.strictEqual(failed.message, "Memory writer (test/writer) failed (HTTP 429)");

			const broken = yield* makeLlmWriter.pipe(Effect.provide(writerWith(new Error("socket hang up")).layer));
			assert.strictEqual((yield* broken({ ...input, gate: yes }).pipe(Effect.flip)).message, "Memory writer (test/writer) failed");
		});
	});

	it.effect("makes the default extractor, the gate then the writer", () =>
		Effect.gen(function* () {
			const { layer } = writerWith({ summary: "x", operations: [] });
			const http = Layer.succeed(HttpClient.HttpClient, HttpClient.make(() => unused));
			const runs = Runs.Runs.of({ migrate: Effect.void, insert: () => Effect.void, put: () => unused, usageReport: () => unused });
			const extract = yield* makeLlmExtractor.pipe(Effect.provide(Layer.mergeAll(layer, http, Layer.succeed(Runs.Runs, runs), OpenRouter.layer.pipe(Layer.provide(Layer.merge(http, layer))))));
			assert.isFunction(extract);
		}),
	);
});

describe("the gated extractor", () => {
	it.effect("stops at the gate's no, with its reason and what it refused", () =>
		Effect.gen(function* () {
			const write = () => Effect.die("the writer must not run");
			const no = gatedExtractor({ gate: () => Effect.succeed({ save: false, reason: "Nothing lasting (80% sure)", refuse: ["a secret", "an ID"], model: "test/gate" }), write });
			assert.deepStrictEqual(yield* no(input), { summary: "Nothing lasting (80% sure) Refused: a secret; an ID.", operations: [], model: "test/gate" });
			const quiet = gatedExtractor({ gate: () => Effect.succeed({ save: false, reason: "Nothing lasting", refuse: [], model: "test/gate" }), write });
			assert.strictEqual((yield* quiet(input)).summary, "Nothing lasting");
		}),
	);

	it.effect("runs the writer on a yes, told what the gate found, and names both models", () =>
		Effect.gen(function* () {
			const told: GateVerdict[] = [];
			const extract = gatedExtractor({
				gate: () => Effect.succeed(yes),
				write: ({ gate }) => Effect.sync(() => (told.push(gate), { summary: "Saved", operations: [], model: "test/writer" })),
			});
			assert.deepStrictEqual(yield* extract(input), { summary: "Saved", operations: [], model: "test/gate → test/writer" });
			assert.deepStrictEqual(told, [yes]);
		}),
	);

	it.effect("shows the gate's questions and the writer's prompt, with their models", () =>
		Effect.gen(function* () {
			const prompt = yield* readExtractPrompt.pipe(Effect.provide(PonderConfig.layerFromEnv({ PONDER_MEMORY_MODEL: "test/writer", PONDER_MEMORY_GATE_MODEL: "test/gate" })));
			assert.match(prompt, /^# Step 1: the gate \(test\/gate, a decision model\)/);
			assert.include(prompt, "# Step 2: the writer (test/writer)");
		}),
	);
});

describe("quotedIn", () => {
	it("finds the person's words, whatever the case, spacing, quote marks and end punctuation", () => {
		assert.isTrue(quotedIn("I said: ‘I’m a Nurse’ at   Ruby Hall.", "\"I'm a nurse\""));
		assert.isTrue(quotedIn("my  name is Asha", "Name is asha."));
		assert.isFalse(quotedIn("I am a nurse", "I am a doctor"));
		// Too short to prove anything.
		assert.isFalse(quotedIn("ok ok", "ok"));
	});
});

describe("the gate's run", () => {
	it.effect("is logged when it can't be recorded, and the gate still answers", () =>
		Effect.gen(function* () {
			const lines: string[] = [];
			const logger = Logger.make(({ message }) => lines.push((Array.isArray(message) ? message : [message]).join(" ")));
			const client = HttpClient.make((request) =>
				Effect.succeed(HttpClientResponse.fromWeb(request, new Response(JSON.stringify({ answers: { save: { noul: 0.2 }, refuse: null } }), { status: 200, headers: { "content-type": "application/json" } }))),
			);
			const runs = Runs.Runs.of({
				migrate: Effect.void,
				insert: () => Effect.fail(new SqlError({ reason: new ConnectionError({ cause: new Error("db down"), message: "db down" }) })),
				put: () => unused,
				usageReport: () => unused,
			});
			const key = OpenRouterKey.OpenRouterKey.of({ key: Effect.succeed("k"), provider: unused, status: unused, check: () => unused, save: () => unused });
			const http = Layer.succeed(HttpClient.HttpClient, client);
			const config = PonderConfig.layerFromEnv({ OPENROUTER_BASE_URL: "http://fake.test/api" });
			const layer = Layer.mergeAll(OpenRouter.layer.pipe(Layer.provide(Layer.merge(http, config))), http, config, Layer.succeed(Runs.Runs, runs), Layer.succeed(OpenRouterKey.OpenRouterKey, key));
			const gate = yield* makeDecisionGate.pipe(Effect.provide(layer));
			const verdict = yield* gate({ ...input, scope: { threadId: "t1" } }).pipe(Effect.provide(Logger.layer([logger])));
			assert.deepStrictEqual(verdict, { save: false, reason: "Nothing lasting (80% sure)", refuse: [], model: "perplexity/pplx-decider-v1.2" });
			assert.lengthOf(lines, 1);
			assert.match(lines[0] ?? "", /^\[memory\] could not record the gate's run:/);
		}),
	);
});

describe("the memory middleware", () => {
	const ctx = { threadId: "t1", user: "p1" };
	const turn = (user: string, reply: string, id: string): UIMessage[] => [
		{ id: `u-${id}`, role: "user", parts: [{ type: "text", text: user }] },
		{ id, role: "assistant", parts: [{ type: "step-start" }, { type: "text", text: reply }] },
	];

	it.live("saves two replies of one thread side by side, and settles when both end, or at the timeout", () =>
		Effect.gen(function* () {
			const release = yield* Deferred.make<void>();
			const saved: MemoryTurn[] = [];
			const adapter: MemoryAdapter<never> = {
				id: "test",
				recall: () => Effect.succeed({ systemPrompt: "" }),
				save: (_scope, saving) => Deferred.await(release).pipe(Effect.andThen(Effect.sync(() => (saved.push(saving), [{ ok: true }])))),
			};
			const memory = yield* makeMemoryMiddleware({ adapter, scope: ({ threadId, user }) => ({ threadId, userId: user }) });
			assert.strictEqual(memory.name, "memory:test");
			yield* memory.save(ctx, turn("I am a nurse", "Noted.", "a1"));
			yield* memory.save(ctx, turn("I live in Pune", "Noted.", "a2"));
			// The timeout passes with both still running.
			yield* memory.settled(ctx.threadId, "1 millis");
			assert.deepStrictEqual(saved, []);
			const settling = yield* Effect.forkChild(memory.settled(ctx.threadId));
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(settling);
			assert.deepStrictEqual(saved.map((each) => each.user).sort(), ["I am a nurse", "I live in Pune"]);
			// Nothing runs: it ends at once.
			yield* memory.settled(ctx.threadId);
			yield* memory.settled("another-thread");
		}).pipe(Effect.scoped, Effect.provide(Logger.layer([]))),
	);
});
