/**
 * The embedder (embeddings.ts) with a fake embedding model and a fake `runs`, and the
 * OpenRouter key (OpenRouterKey.ts) with fake secrets: no database, no network.
 */
import { assert, describe, it } from "@effect/vitest";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import { APICallError } from "ai";
import { MockEmbeddingModelV4 } from "ai/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PonderConfig from "../config.ts";
import * as Secrets from "../secrets/Secrets.ts";
import * as Runs from "../telemetry/Runs.ts";
import { makeEmbedder, vectorLiteral, type SystemRun } from "./embeddings.ts";
import * as OpenRouter from "./OpenRouter.ts";
import * as OpenRouterKey from "./OpenRouterKey.ts";

const unused = Effect.die("unused");

/** The fake model: one vector of a value's length, unless the batch or the value is refused. */
type Behaviour = { batch404?: boolean; failValues?: Set<string>; hang?: boolean; noCost?: boolean };
function embedderWith(behaviour: Behaviour) {
	const calls: string[][] = [];
	const model = new MockEmbeddingModelV4({
		maxEmbeddingsPerCall: 100,
		doEmbed: async ({ values, abortSignal }) => {
			calls.push(values);
			if (behaviour.hang) await new Promise((_, reject) => abortSignal?.addEventListener("abort", () => reject(new Error("aborted"))));
			if (behaviour.batch404 && values.length > 1) throw new APICallError({ message: "No endpoints", url: "u", requestBodyValues: {}, statusCode: 404, isRetryable: false });
			if (values.some((value) => behaviour.failValues?.has(value)))
				throw new APICallError({ message: "Bad value", url: "u", requestBodyValues: {}, statusCode: 400, isRetryable: false });
			return {
				embeddings: values.map((value) => [value.length, 1]),
				usage: { tokens: values.length * 3 },
				providerMetadata: behaviour.noCost ? undefined : { openrouter: { usage: { cost: 0.5 } } },
				warnings: [],
			};
		},
	});
	const provider = { textEmbeddingModel: () => model } as unknown as OpenRouterProvider;
	const rows: Runs.RunRow[] = [];
	const layer = Layer.mergeAll(
		PonderConfig.layerFromEnv({ PONDER_EMBEDDING_MODEL: "test/embed" }),
		Layer.succeed(
			OpenRouterKey.OpenRouterKey,
			OpenRouterKey.OpenRouterKey.of({ key: Effect.succeed("k"), provider: Effect.succeed(provider), status: unused, check: () => unused, save: () => unused }),
		),
		Layer.succeed(Runs.Runs, Runs.Runs.of({ migrate: unused, insert: (row) => Effect.sync(() => void rows.push(row)), put: () => unused, usageReport: () => unused })),
	);
	return { calls, rows, layer };
}

const run = (id: string): SystemRun => ({ id, functionId: "memory-embed", user: "u1", threadId: null });

describe("makeEmbedder", () => {
	it.effect("embeds a batch in one call, with one row of its cost", () => {
		const fake = embedderWith({});
		return Effect.gen(function* () {
			const embedder = yield* makeEmbedder;
			assert.strictEqual(embedder.model, "test/embed");
			assert.deepStrictEqual(yield* embedder.embedMany(["ab", "abc"], run("r1")), [
				[2, 1],
				[3, 1],
			]);
			assert.deepStrictEqual(fake.calls, [["ab", "abc"]]);
			assert.deepStrictEqual(
				fake.rows.map(({ id, steps, inputTokens, costUsd, finishReason }) => ({ id, steps, inputTokens, costUsd, finishReason })),
				[{ id: "r1", steps: 1, inputTokens: 6, costUsd: 0.5, finishReason: "stop" }],
			);
		}).pipe(Effect.provide(fake.layer));
	});

	it.effect("embeds each value alone once OpenRouter refuses a batch with 404, and adds them up in one row", () => {
		const fake = embedderWith({ batch404: true, noCost: true });
		return Effect.gen(function* () {
			const embedder = yield* makeEmbedder;
			assert.deepStrictEqual(yield* embedder.embedMany(["a", "bb", "a"], run("r1")), [
				[1, 1],
				[2, 1],
				[1, 1],
			]);
			// The next batch goes value by value at once.
			assert.deepStrictEqual(yield* embedder.embedMany(["ccc", "dddd"], run("r2")), [
				[3, 1],
				[4, 1],
			]);
			assert.deepStrictEqual(fake.calls, [["a", "bb", "a"], ["a"], ["bb"], ["ccc"], ["dddd"]]);
			assert.deepStrictEqual(
				fake.rows.map(({ id, steps, costUsd }) => ({ id, steps, costUsd })),
				[
					{ id: "r1", steps: 2, costUsd: null },
					{ id: "r2", steps: 2, costUsd: null },
				],
			);
		}).pipe(Effect.provide(fake.layer));
	});

	it.effect("keeps the vectors of a failed batch for its next try, and a row of what it paid for", () => {
		const failValues = new Set(["bad"]);
		const fake = embedderWith({ batch404: true, failValues });
		return Effect.gen(function* () {
			const embedder = yield* makeEmbedder;
			const failed = yield* Effect.exit(embedder.embedMany(["good", "bad"], run("r1")));
			assert.isTrue(Exit.isFailure(failed));
			assert.match(fake.rows[0]!.id, /^r1:failed:/);
			assert.strictEqual(fake.rows[0]!.finishReason, "error");
			// More failed batches than are kept: the oldest goes.
			for (const id of ["r2", "r3", "r4", "r5"]) yield* Effect.exit(embedder.embedMany(["fine", "bad"], run(id)));
			failValues.clear();
			fake.calls.length = 0;
			assert.deepStrictEqual(yield* embedder.embedMany(["fine", "bad"], run("r5")), [
				[4, 1],
				[3, 1],
			]);
			assert.deepStrictEqual(fake.calls, [["bad"]], "only the value that failed is paid for again");
			fake.calls.length = 0;
			yield* embedder.embedMany(["good", "bad"], run("r1"));
			assert.deepStrictEqual(fake.calls, [["good"], ["bad"]], "r1's vectors were dropped as the oldest");
		}).pipe(Effect.provide(fake.layer));
	});

	it.effect("fails a single value at once, with no row", () => {
		const fake = embedderWith({ failValues: new Set(["bad"]) });
		return Effect.gen(function* () {
			const embedder = yield* makeEmbedder;
			const error = yield* Effect.flip(embedder.embedMany(["bad"], run("r1")));
			assert.strictEqual(error._tag, "EmbeddingFailed");
			assert.deepStrictEqual(fake.rows, []);
		}).pipe(Effect.provide(fake.layer));
	});

	it.live("aborts a call that takes longer than its timeout and honours options objects", () => {
		const fake = embedderWith({ hang: true });
		return Effect.gen(function* () {
			const embedder = yield* makeEmbedder;
			const error = yield* Effect.flip(embedder.embedMany(["slow"], run("r1"), "20 millis"));
			assert.strictEqual(error._tag, "EmbeddingTimedOut");
			const errorWithOptions = yield* Effect.flip(embedder.embedMany(["slow"], run("r2"), { timeout: "20 millis", maxRetries: 0 }));
			assert.strictEqual(errorWithOptions._tag, "EmbeddingTimedOut");
		}).pipe(Effect.provide(fake.layer));
	});

	it("writes a vector as pgvector reads it", () => {
		assert.strictEqual(vectorLiteral([0.1, 0.2]), "[0.1,0.2]");
	});
});

describe("OpenRouterKey", () => {
	type SecretsFake = { saved?: string; unreadable?: boolean; info?: Secrets.SecretInfo };
	const keyLayer = (fake: SecretsFake, env: Record<string, string> = {}) => {
		const secrets = Secrets.Secrets.of({
			migrate: unused,
			read: () =>
				fake.unreadable
					? Effect.fail(new Secrets.UnreadableSecret({ problem: "decrypt", secret: "openrouter_api_key", key: "BETTER_AUTH_SECRET" }))
					: Effect.succeed(Option.fromNullishOr(fake.saved)),
			info: () => Effect.succeed(Option.fromNullishOr(fake.info)),
			save: (_name, value) => Effect.sync(() => void (fake.saved = value)),
			seal: () => unused,
			unseal: () => unused,
		});
		const http = Layer.succeed(
			HttpClient.HttpClient,
			HttpClient.make(() => Effect.die("no requests")),
		);
		return OpenRouterKey.layer.pipe(
			Layer.provide(OpenRouter.layer),
			Layer.provide(Layer.mergeAll(Layer.succeed(Secrets.Secrets, secrets), http, PonderConfig.layerFromEnv({ OPENROUTER_BASE_URL: "http://fake.test/api", ...env }))),
		);
	};
	const quiet = Logger.layer([]);
	const info: Secrets.SecretInfo = { updatedAt: new Date("2026-12-01T00:00:00Z"), updatedBy: "Admin" };

	it.effect("fails with NoOpenRouterKey when none is saved or set", () =>
		Effect.gen(function* () {
			const keys = yield* OpenRouterKey.OpenRouterKey;
			const error = yield* Effect.flip(keys.key);
			assert.strictEqual(error._tag, "NoOpenRouterKey");
			assert.strictEqual(error.message, "There is no OpenRouter key. An admin can add one in /admin, Settings.");
			assert.deepStrictEqual(yield* keys.status, { source: "none", unreadable: false, updatedAt: null, updatedBy: null });
		}).pipe(Effect.provide(keyLayer({}))),
	);

	it.effect("uses the environment's key while the saved one can't be read, and says so", () =>
		Effect.gen(function* () {
			const keys = yield* OpenRouterKey.OpenRouterKey;
			assert.strictEqual(yield* keys.key, "sk-env");
			assert.deepStrictEqual(yield* keys.status, { source: "settings", unreadable: true, ...info });
			const provider = yield* keys.provider;
			assert.isFunction(provider.textEmbeddingModel);
		}).pipe(Effect.provide(Layer.mergeAll(keyLayer({ unreadable: true, info }, { OPENROUTER_API_KEY: "sk-env" }), quiet))),
	);

	it.effect("fails when the saved key can't be read and the environment has none", () =>
		Effect.gen(function* () {
			const keys = yield* OpenRouterKey.OpenRouterKey;
			assert.strictEqual((yield* Effect.flip(keys.key))._tag, "UnreadableSecret");
		}).pipe(Effect.provide(keyLayer({ unreadable: true }))),
	);

	it.effect("reports the environment's key, and a saved key once saved, at once", () => {
		const fake: SecretsFake = {};
		return Effect.gen(function* () {
			const keys = yield* OpenRouterKey.OpenRouterKey;
			assert.deepStrictEqual(yield* keys.status, { source: "environment", unreadable: false, updatedAt: null, updatedBy: null });
			assert.strictEqual(yield* keys.key, "sk-env");
			const envProviderA = yield* keys.provider;
			const envProviderB = yield* keys.provider;
			assert.strictEqual(envProviderA, envProviderB, "memoizes provider while key is unchanged");
			yield* keys.save("sk-saved", "admin-1");
			assert.strictEqual(fake.saved, "sk-saved");
			assert.strictEqual(yield* keys.key, "sk-saved");
			const savedProvider = yield* keys.provider;
			assert.notStrictEqual(savedProvider, envProviderA, "creates a new provider after key change");
			fake.info = info;
			assert.deepStrictEqual(yield* keys.status, { source: "settings", unreadable: false, ...info });
		}).pipe(Effect.provide(keyLayer(fake, { OPENROUTER_API_KEY: "sk-env" })));
	});
});
