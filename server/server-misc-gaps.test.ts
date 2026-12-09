/**
 * Small parts of the server that no other test reaches:
 * - GET /api/threads/:id from the cache (thread-cache.ts): no thread yet, a 304, brotli,
 *   gzip made once, plain JSON, and the cache's size limit.
 * - web_search and web_fetch when they fail (search/tool.ts): each failure is an answer.
 * - The Python sandbox's start-up check and a run over its memory (python/pyodide.ts),
 *   with a fake Deno: a shell script.
 * - runMain (runtime/main.ts) and the tests' global set-up (test-database.ts).
 * The services these use are fakes; the page fetch and the app's runtime are mocked.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import { ConnectionError, SqlError } from "effect/sql/SqlError";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Agent } from "undici";
import * as PonderConfig from "./config.ts";
import * as NetGuard from "./net/NetGuard.ts";
import { NoOpenRouterKey } from "./openrouter/OpenRouterKey.ts";
import * as Sandbox from "./python/pyodide.ts";
import { SearchFailed, SearchBackend } from "./search/backend.ts";
import { UnreadableSecret } from "./secrets/Secrets.ts";
import * as CompactionStore from "./compaction/store.ts";
import * as AutoRouter from "./models/AutoRouter.ts";
import * as ModelCalls from "./telemetry/ModelCalls.ts";
import * as Runs from "./telemetry/Runs.ts";
import type { ModelCall } from "./workflow/model-call.ts";
import * as ModelAttempt from "./workflow/model-attempt.ts";
import * as ChatModels from "./workflow/model.ts";
import * as WorkflowRuns from "./workflow/WorkflowRuns.ts";
import * as ThreadCache from "./thread-cache.ts";
import * as Threads from "./threads/Threads.ts";
import * as ThreadRuns from "./workflow/runs.ts";

const fakes = vi.hoisted(() => ({ page: undefined as unknown, runtimeExit: undefined as unknown, disposed: 0 }));

vi.mock("./search/fetch-page.ts", async (importOriginal) => {
	const original = await importOriginal<typeof import("./search/fetch-page.ts")>();
	const Effect = await import("effect/Effect");
	return { ...original, fetchPage: () => Effect.suspend(() => fakes.page as Effect.Effect<never, InstanceType<typeof original.PageUnreachable>>) };
});
vi.mock("./runtime/runtime.ts", () => ({
	runtime: () => ({ runPromiseExit: async () => fakes.runtimeExit }),
	dispose: async () => void fakes.disposed++,
}));

const { executeWebFetch, executeWebSearch } = await import("./search/tool.ts");
const { PageUnreachable } = await import("./search/fetch-page.ts");
const { runMain } = await import("./runtime/main.ts");
const { setup } = await import("./test-database.ts");

const quiet = Logger.layer([]);

describe("threadResponse", () => {
	type World = { version: Option.Option<Threads.ThreadVersion>; run: Option.Option<ThreadRuns.ThreadRun>; loads: number };
	const world: World = { version: Option.none(), run: Option.none(), loads: 0 };
	const layer = Layer.mergeAll(
		ThreadCache.layer,
		Layer.mock(Threads.Threads)({
			version: () => Effect.sync(() => world.version),
			loadJson: () => Effect.sync(() => (world.loads++, '[{"id":"m1"}]')),
		}),
		Layer.mock(ThreadRuns.ThreadRuns)({ latest: () => Effect.sync(() => world.run) }),
	);
	const runtime = ManagedRuntime.make(layer);
	const app = new Hono().get("/:id", (c) => runtime.runPromise(ThreadCache.threadResponse(c, c.req.param("id"), "o1")));
	const get = (id: string, headers: Record<string, string> = {}) => app.request(`/${id}`, { headers });
	afterAll(() => runtime.dispose());

	it("answers a thread not saved yet with no messages, never cached", async () => {
		const response = await get("t0");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ messages: [], running: false });
	});

	it("gives brotli, gzip made once, or plain JSON, and a 304 for the same version", async () => {
		world.version = Option.some({ updatedAt: new Date(1_000), workspaceId: "w1" });
		world.run = Option.some({ threadId: "t1", runId: "r1", model: "m", finished: true, cancelled: false, failed: true, continued: null });
		const br = await get("t1", { "Accept-Encoding": "br, gzip" });
		const etag = br.headers.get("etag");
		expect(etag).toBe('"1000-failed-ww1"');
		expect(br.headers.get("content-encoding")).toBe("br");
		const body = JSON.parse(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString()) as unknown;
		expect(body).toEqual({ messages: [{ id: "m1" }], running: false, failed: true, workspaceId: "w1" });

		const gzip = await get("t1", { "Accept-Encoding": "gzip" });
		expect(gzip.headers.get("content-encoding")).toBe("gzip");
		expect(gunzipSync(Buffer.from(await gzip.arrayBuffer())).toString()).toBe(JSON.stringify(body));
		const again = await get("t1", { "Accept-Encoding": "gzip" });
		expect(again.headers.get("content-encoding")).toBe("gzip");

		const plain = await get("t1");
		expect(plain.headers.get("content-encoding")).toBeNull();
		expect(await plain.json()).toEqual(body);
		expect(world.loads).toBe(1);

		expect((await get("t1", { "If-None-Match": `W/${etag}, "other"` })).status).toBe(304);

		world.run = Option.some({ threadId: "t1", runId: "r2", model: "m", finished: false, cancelled: false, failed: false, continued: null });
		world.version = Option.some({ updatedAt: new Date(2_000), workspaceId: null });
		expect((await get("t1")).headers.get("etag")).toBe('"2000-running"');
	});
});

describe("ThreadCache", () => {
	it("forgets a thread, and evicts the least recently used past its size", async () => {
		const big = "a".repeat(40 * 1024 * 1024);
		let made = 0;
		const body = (text: string) => Effect.sync(() => (made++, text));
		await Effect.runPromise(
			Effect.gen(function* () {
				const cache = yield* ThreadCache.ThreadCache;
				const first = yield* cache.entry("t1", "v1", body(big));
				// The gzip of an entry that is no longer kept is not counted.
				yield* cache.forget("t1");
				yield* cache.forget("t1");
				yield* cache.gzip("t1", first);
				yield* cache.entry("t1", "v1", body(big));
				yield* cache.entry("t2", "v1", body(big));
				// t1 went first: it is made again.
				yield* cache.entry("t1", "v1", body(big));
				expect(made).toBe(4);
				yield* cache.entry("t1", "v1", body(big));
				expect(made).toBe(4);
			}).pipe(Effect.provide(ThreadCache.layer)),
		);
	}, 30_000);
});

describe("web_search and web_fetch", () => {
	const searching = (search: SearchBackend["Service"]["search"], insertFails = false) => {
		const rows: Runs.RunRow[] = [];
		const layer = Layer.mergeAll(
			Layer.succeed(SearchBackend, SearchBackend.of({ name: "fake", search })),
			Layer.mock(Runs.Runs)({
				insert: (row) => (insertFails ? Effect.fail(new SqlError({ reason: new ConnectionError({ cause: new Error("db down"), message: "db down" }) })) : Effect.sync(() => void rows.push(row))),
			}),
			quiet,
		);
		return Effect.runPromise(executeWebSearch({ query: "weather" }, { threadId: "t1", owner: "o1" }).pipe(Effect.provide(layer)));
	};

	it("says when a search found nothing, and turns every failure into an answer", async () => {
		expect(await searching(() => Effect.succeed({ model: "m", results: [], inputTokens: 1, outputTokens: 1, costUsd: 0 }))).toEqual({ query: "weather", results: [], error: "No results. Try other words." });
		const failure = { query: "weather", results: [], error: "The search failed. Try again, or answer without it and say so." };
		expect(await searching(() => Effect.fail(new SearchFailed({ backend: "fake", status: 502 })))).toEqual(failure);
		expect(await searching(() => Effect.fail(new SearchFailed({ backend: "fake", cause: new Error("fetch failed") })))).toEqual(failure);
		expect(await searching(() => Effect.fail(new NoOpenRouterKey()))).toEqual(failure);
		expect(await searching(() => Effect.fail(new UnreadableSecret({ problem: "decrypt" })))).toEqual(failure);
		const found = { model: "m", results: [{ title: "Sunny", url: "https://w.example", text: "Sunny today" }], inputTokens: 1, outputTokens: 1, costUsd: 0 };
		expect(await searching(() => Effect.succeed(found))).toEqual({ query: "weather", results: [{ n: 1, title: "Sunny", url: "https://w.example", text: "Sunny today" }] });
		expect(await searching(() => Effect.succeed(found), true)).toEqual(failure);
	});

	it("says a page that took too long, or that could not be reached, and why", async () => {
		const fetching = (error: InstanceType<typeof PageUnreachable>) => {
			fakes.page = Effect.fail(error);
			const guard = NetGuard.NetGuard.of({ privateNetworksAllowed: false, publicAgent: new Agent(), fetch: () => Promise.reject(new Error("unused")), mcpUrlProblem: () => Option.none() });
			return Effect.runPromise(executeWebFetch({ url: "https://slow.example" }).pipe(Effect.provideService(NetGuard.NetGuard, guard)));
		};
		expect(await fetching(new PageUnreachable({ timedOut: true }))).toEqual({ url: "https://slow.example", error: "The page took too long to answer." });
		expect(await fetching(new PageUnreachable({ timedOut: false, cause: new Error("fetch failed", { cause: new Error("connect ECONNREFUSED") }) }))).toEqual({
			url: "https://slow.example",
			error: "Could not read the page: connect ECONNREFUSED",
		});
		expect(await fetching(new PageUnreachable({ timedOut: false, cause: "The operation was aborted" }))).toEqual({ url: "https://slow.example", error: "The page took too long to answer." });
	});
});

describe("the Python sandbox", () => {
	let dir = "";
	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "ponder-sandbox-"));
		await mkdir(join(dir, "ready/node_modules/pyodide"), { recursive: true });
		await mkdir(join(dir, "ready/vendor/dill"), { recursive: true });
		await writeFile(join(dir, "ready/node_modules/pyodide/pyodide.asm.wasm"), "");
		await writeFile(join(dir, "ready/vendor/dill/__init__.py"), "");
		await writeFile(join(dir, "deno-sleeps"), `#!/bin/sh\nexec "${process.execPath}" -e "setTimeout(() => {}, 30000)"\n`);
		await writeFile(join(dir, "deno-fails"), "#!/bin/sh\nexit 3\n");
		await chmod(join(dir, "deno-sleeps"), 0o755);
		await chmod(join(dir, "deno-fails"), 0o755);
		await writeFile(join(dir, "deno-works"), "#!/bin/sh\necho 'deno 2.5.0 (stable)'\n");
		await chmod(join(dir, "deno-works"), 0o755);
	});
	afterAll(() => rm(dir, { recursive: true, force: true }));

	const sandbox = <A>(env: Record<string, string>, use: (sandbox: Sandbox.Sandbox["Service"]) => Effect.Effect<A>) =>
		Effect.runPromise(Sandbox.Sandbox.use(use).pipe(Effect.provide(Sandbox.layer.pipe(Layer.provide(PonderConfig.layerFromEnv(env)))), Effect.provide(quiet)));

	it("turns Python off when the sandbox is not set up, or Deno can't be run", async () => {
		expect(await sandbox({ PONDER_SANDBOX_DIR: join(dir, "missing") }, (python) => python.check)).toBe(false);
		expect(await sandbox({ PONDER_SANDBOX_DIR: join(dir, "ready"), PONDER_DENO: join(dir, "no-such-deno") }, (python) => python.check)).toBe(false);
		expect(await sandbox({ PONDER_SANDBOX_DIR: join(dir, "ready"), PONDER_DENO: join(dir, "deno-fails") }, (python) => python.check)).toBe(false);
	});

	it("is off when PONDER_PYTHON is, and says so once the check has answered", async () => {
		expect(await sandbox({ PONDER_PYTHON: "off" }, (python) => Effect.gen(function* () {
			const before = yield* python.readyNow;
			const checked = yield* python.check;
			return [before, checked, yield* python.readyNow, yield* python.ready];
		}))).toEqual([Option.none(), false, Option.some(false), false]);
		expect(await sandbox({ PONDER_SANDBOX_DIR: join(dir, "ready"), PONDER_DENO: join(dir, "deno-works") }, (python) => python.check)).toBe(true);
	});

	it("says the sandbox failed when Deno can't start", async () => {
		const reply = await sandbox({ PONDER_SANDBOX_DIR: join(dir, "ready"), PONDER_DENO: join(dir, "no-such-deno") }, (python) => python.run({ code: "print(1)" }));
		expect(reply).toMatchObject({ ok: false, error: "The sandbox failed: no reply" });
	});

	it("stops a run that uses more memory than it may, and ends its process", async () => {
		const reply = await sandbox({ PONDER_SANDBOX_DIR: join(dir, "ready"), PONDER_DENO: join(dir, "deno-sleeps"), PYTHON_MEMORY_MB: "0" }, (python) => python.run({ code: "print(1)" }));
		expect(reply).toMatchObject({ ok: false, stopped: "memory", error: "The run was stopped: it used more than 0 MB of memory." });
	}, 10_000);
});

describe("runMain", () => {
	it("gives the program's value, and disposes the runtime", async () => {
		fakes.runtimeExit = Exit.succeed(42);
		expect(await runMain(Effect.succeed(42))).toBe(42);
		expect(fakes.disposed).toBe(1);
	});

	it("prints a failure, sets exit code 1, and disposes the runtime", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const before = process.exitCode;
		fakes.runtimeExit = Exit.fail(new Error("boom"));
		try {
			expect(await runMain(Effect.fail(new Error("boom")))).toBeUndefined();
			expect(process.exitCode).toBe(1);
			expect(String(errors.mock.calls[0]?.[0])).toContain("boom");
			expect(fakes.disposed).toBe(2);
		} finally {
			process.exitCode = before;
			errors.mockRestore();
		}
	});
});

describe("the tests' global set-up", () => {
	it("does nothing without TEST_DATABASE_URL, and makes pgvector with it", async () => {
		const url = process.env.TEST_DATABASE_URL;
		delete process.env.TEST_DATABASE_URL;
		try {
			await setup();
		} finally {
			if (url !== undefined) process.env.TEST_DATABASE_URL = url;
		}
		if (url) await setup();
	});
});

describe("small parts that say what went wrong", () => {
	it("give the sentence of each error", async () => {
		const { FileRefused, refusalText } = await import("./files.ts");
		expect(new FileRefused({ reason: "not-pdf" }).message).toBe("The file was refused: not-pdf.");
		expect(refusalText("a.bin", new FileRefused({ reason: "unknown-type" }))).toBe('"a.bin" can\'t be read. Attach an image, a PDF, or a CSV, text, Markdown or JSON file.');
		expect(refusalText("a.pdf", new FileRefused({ reason: "not-pdf" }))).toBe('"a.pdf" can\'t be read. It does not look like a PDF.');
		expect(refusalText("a.png", new FileRefused({ reason: "not-image" }))).toBe('"a.png" can\'t be read. It does not look like an image.');

		const { PdfTextError } = await import("./pdf-text.ts");
		expect(["stopped", "too-large", "failed"].map((reason) => new PdfTextError({ reason: reason as "stopped" | "too-large" | "failed" }).message)).toEqual([
			"the reader stopped before it answered",
			"the PDF has too much text to keep",
			"pdf.js could not read the PDF",
		]);

		const { NoWebBuild } = await import("./web-build.ts");
		expect(new NoWebBuild({ cause: new Error("x") }).message).toBe("The web app's build could not be read.");
		const { EmbeddingTimedOut, problem } = await import("./memory/errors.ts");
		expect(new EmbeddingTimedOut({ model: "e/m" }).message).toBe("Embeddings (e/m) timed out");
		expect(problem(42)).toBe("42");
		const { NoPrivateModel } = await import("./models/AutoRouter.ts");
		expect(new NoPrivateModel().message).toBe("No model has a private endpoint now, so Auto can't run. Try again later.");
		const { NoApprovalSecret } = await import("./workflow/approval-secret.ts");
		expect(new NoApprovalSecret().message).toBe("BETTER_AUTH_SECRET is not set.");
		const { classifyModelError } = await import("./workflow/model-errors.ts");
		expect(classifyModelError(42, 1).reason).toBe("42");
	});

	it("estimate a file of another kind by its bytes, and a character outside the BMP as 4 bytes", async () => {
		const { estimate } = await import("./compaction/tokens.ts");
		expect(estimate([{ type: "file", mediaType: "application/zip", data: new Uint8Array(400) }]).media).toBe(100);
		expect(estimate("😀").text).toBe(estimate("abcd").text);
	});

	it("name the parts of a tool's result that Ponder can't show", async () => {
		const { resultText } = await import("./mcp/tools.ts");
		const { text } = resultText({
			content: [
				{ type: "image", mimeType: "image/png" },
				{ type: "audio", mimeType: undefined },
				{ type: "resource", resource: { uri: "file:///a", text: "inside" } },
				{ type: "resource", resource: { uri: "file:///b" } },
				{ type: "resource_link", uri: "https://x.example/c" },
				{ type: "resource_link", uri: "https://x.example/d", name: "D" },
			],
		});
		expect(text.split("\n\n")).toEqual([
			"[image (image/png) left out: Ponder can't show it yet]",
			"[audio (unknown type) left out: Ponder can't show it yet]",
			"inside",
			"[file file:///b left out]",
			"[link: https://x.example/c https://x.example/c]",
			"[link: D https://x.example/d]",
		]);
	});

	it("write a tool's signature for a schema with properties and no type, and one with none", async () => {
		const { signature } = await import("./mcp/signature.ts");
		expect(signature("find", { properties: { q: { type: "string" } } })).toContain("q");
		expect(signature("any", {})).toBe("any(unknown)");
		expect(signature("both", { allOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "string" }] })).toContain("&");
	});

	it("say which values an enum takes", async () => {
		const { inputProblems } = await import("./mcp/validate.ts");
		expect(inputProblems({ type: "object", properties: { size: { enum: ["s", "m"] } } }, { size: "xl" })).toEqual(['input.size must be one of "s", "m"']);
	});

	it("name an error's kind for a span", async () => {
		const { errorType } = await import("./tracing/Tracing.ts");
		expect(errorType({ _tag: "SqlError", reason: { _tag: "ConnectionError", cause: new Error("down") } })).toBe("ConnectionError");
		expect(errorType(null)).toBe("_OTHER");
	});

	it("send the spans of the tool calls the loop ran", async () => {
		const { sendToolSpans } = await import("./workflow/tool-spans.ts");
		sendToolSpans([{ name: "web_search", callId: "c1", start: 1, end: 2, failed: false }]);
	});
});

describe("a model attempt whose records fail", () => {
	const dbDown = () => new SqlError({ reason: new ConnectionError({ cause: new Error("db down"), message: "db down" }) });
	const answer = (generationId: string): LanguageModelV4StreamPart[] => [
		{ type: "stream-start", warnings: [] },
		{ type: "response-metadata", id: generationId, modelId: "test/model" },
		{ type: "text-start", id: "t" },
		{ type: "text-delta", id: "t", delta: "Hi." },
		{ type: "text-end", id: "t" },
		{ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } } },
	];
	const attempt = async (parts: LanguageModelV4StreamPart[] | Error) => {
		const logs: string[] = [];
		const logger = Logger.make(({ message }) => void logs.push((Array.isArray(message) ? message : [message]).map(String).join(" ")));
		const model = new MockLanguageModelV4({
			doStream: async () => {
				if (parts instanceof Error) throw parts;
				return { stream: simulateReadableStream({ chunks: parts }) };
			},
		});
		const record: ModelCalls.ModelCallRecord = { id: "rec", start: () => Effect.fail(dbDown()), finish: () => Effect.void, fail: () => Effect.fail(dbDown()) };
		const layer = Layer.mergeAll(
			Layer.mock(ModelCalls.ModelCalls)({ record: () => Effect.succeed(record) }),
			Layer.mock(ChatModels.ChatModels)({ make: () => Effect.succeed(model) }),
			Layer.mock(WorkflowRuns.WorkflowRuns)({ status: () => Effect.succeed("running" as const) }),
			Layer.mock(CompactionStore.CompactionStore)({ saveTokenRatio: () => Effect.fail(dbDown()) }),
			Layer.mock(AutoRouter.AutoRouter)({ answeringModel: () => Effect.succeedNone }),
			Logger.layer([logger]),
		);
		const call: ModelCall = { runId: "r1", threadId: "t1", owner: "o1", modelId: "test/model", instructions: "Answer.", messages: [{ role: "user", content: "Hi" }], tools: [], estimated: { text: 80, media: 0 } };
		const exit = await Effect.runPromiseExit(ModelAttempt.run(call, new WritableStream<ModelCallStreamPart>(), { stepId: "s1", attempt: 1 }).pipe(Effect.provide(layer)));
		return { exit, logs };
	};

	it("logs a started call and a token ratio it could not record, and still answers", async () => {
		const { exit, logs } = await attempt(answer("gen-1"));
		expect(Exit.isSuccess(exit)).toBe(true);
		expect(logs.some((line) => line.startsWith("model-attempt: could not record a started call:"))).toBe(true);
		expect(logs.some((line) => line.startsWith("model-attempt: could not save the token ratio:"))).toBe(true);
	});

	it("logs a failed call it could not record, and fails the attempt", async () => {
		const { exit, logs } = await attempt(new Error("model refused"));
		expect(Exit.isFailure(exit)).toBe(true);
		expect(logs.some((line) => line.startsWith("model-attempt: could not record a failed call:"))).toBe(true);
	});
});
