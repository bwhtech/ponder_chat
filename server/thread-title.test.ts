/**
 * The thread's title (thread-title.ts) when it can't be written: no first message, no
 * OpenRouter key, a key that can't be read, a model that failed, and a database that
 * failed. Each keeps the fallback name and fails nothing. The model is a fake, and the
 * database is an address where nothing listens.
 */
import { assert, describe, it } from "@effect/vitest";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PonderConfig from "./config.ts";
import * as OpenRouterKey from "./openrouter/OpenRouterKey.ts";
import * as Database from "./runtime/Database.ts";
import * as Secrets from "./secrets/Secrets.ts";
import * as Settings from "./settings/Settings.ts";
import { isFirstMessage, nameThread, sanitizeTitle, TitleNotWritten } from "./thread-title.ts";

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const unused = Effect.die("unused");
const run = { threadId: "t1", user: "u1" };
const message = (text: string, role: "user" | "assistant" = "user"): UIMessage => ({ id: `${role}-${text}`, role, parts: [{ type: "text", text }] });

/** The model answers with `answer`, or throws it. */
function providerWith(answer: () => string) {
	const model = new MockLanguageModelV4({
		doGenerate: async () => ({ content: [{ type: "text", text: answer() }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }),
	});
	return (() => model) as unknown as OpenRouterProvider;
}

function world(provider: Effect.Effect<OpenRouterProvider, OpenRouterKey.NoOpenRouterKey | Secrets.UnreadableSecret>, titleModel = "test/title") {
	const logs: string[] = [];
	const logger = Logger.make(({ message: logged }) => void logs.push((Array.isArray(logged) ? logged : [logged]).map(String).join(" ")));
	const key = OpenRouterKey.OpenRouterKey.of({ key: unused, provider, status: unused, check: () => unused, save: () => unused });
	// Nothing listens on port 9: a query fails at once, as a database that is down.
	const config = PonderConfig.layerFromEnv({ DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:9/none" });
	const settings = Settings.Settings.of({ get: Effect.succeed({ titleModel }) } as unknown as Settings.Settings["Service"]);
	const layer = Layer.mergeAll(Layer.succeed(OpenRouterKey.OpenRouterKey, key), Layer.succeed(Settings.Settings, settings), Logger.layer([logger])).pipe(
		Layer.provideMerge(Database.layer),
		Layer.provideMerge(config),
	);
	return { logs, layer };
}

describe("nameThread", () => {
	it.effect("does nothing for a first message with no text, as a bare /skill command", () => {
		const { logs, layer } = world(unused);
		return Effect.gen(function* () {
			yield* nameThread(run, [message("  /summarize  ")]);
			assert.deepStrictEqual(logs, []);
		}).pipe(Effect.provide(layer));
	});

	it.effect("logs a missing or unreadable key, and fails nothing", () => {
		const none = world(Effect.fail(new OpenRouterKey.NoOpenRouterKey()));
		const unreadable = world(Effect.fail(new Secrets.UnreadableSecret({ problem: "decrypt", secret: "openrouter_api_key", key: "BETTER_AUTH_SECRET" })));
		return Effect.gen(function* () {
			yield* nameThread(run, [message("Plan a trip to Goa")]).pipe(Effect.provide(none.layer));
			assert.match(none.logs[0]!, /^thread title: There is no OpenRouter key/);
			yield* nameThread(run, [message("Plan a trip to Goa")]).pipe(Effect.provide(unreadable.layer));
			assert.match(unreadable.logs[0]!, /^thread title: /);
		});
	});

	it.effect("logs a model that failed, with its error or what it threw", () => {
		const failing = world(
			Effect.succeed(
				providerWith(() => {
					throw new Error("model down");
				}),
			),
		);
		const throwing = world(
			Effect.succeed(
				providerWith(() => {
					throw "a string";
				}),
			),
		);
		return Effect.gen(function* () {
			yield* nameThread(run, [message("Plan a trip")]).pipe(Effect.provide(failing.layer));
			assert.include(failing.logs[0], "model down");
			yield* nameThread(run, [message("Plan a trip")]).pipe(Effect.provide(throwing.layer));
			assert.include(throwing.logs[0], "a string");
		});
	});

	it.live("logs a title that could not be saved", () => {
		const { logs, layer } = world(Effect.succeed(providerWith(() => JSON.stringify({ title: "Trip plan for Goa" }))));
		return Effect.gen(function* () {
			yield* nameThread(run, [message("Plan a trip to Goa")]);
			assert.strictEqual(logs.length, 1);
			assert.match(logs[0]!, /^thread title: /);
		}).pipe(Effect.provide(layer));
	});

	it.live("retries without disabling reasoning when the endpoint says reasoning is mandatory, and remembers the model", () => {
		const optionsSeen: Array<{ reasoning?: unknown }> = [];
		const provider = ((_: string, options: { reasoning?: unknown }) => {
			optionsSeen.push(options);
			return new MockLanguageModelV4({
				doGenerate: async () => {
					if (options.reasoning) throw new Error("Reasoning is mandatory for this endpoint and cannot be disabled.");
					return { content: [{ type: "text", text: JSON.stringify({ title: "Welcome mail" }) }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] };
				},
			});
		}) as unknown as OpenRouterProvider;
		const { logs, layer } = world(Effect.succeed(provider), "test/mandatory-reasoning-title");
		return Effect.gen(function* () {
			yield* nameThread(run, [message("Write a welcome mail")]);
			// First call tried disabling reasoning and retried without it; the only log is the closed test DB on save.
			assert.deepStrictEqual(
				optionsSeen.map((seen) => Boolean(seen.reasoning)),
				[true, false],
			);
			assert.notInclude(logs[0] ?? "", "Reasoning is mandatory");
			// Next call for the same model skips disabling reasoning right away.
			yield* nameThread(run, [message("Write another mail")]);
			assert.deepStrictEqual(
				optionsSeen.map((seen) => Boolean(seen.reasoning)),
				[true, false, false],
			);
		}).pipe(Effect.provide(layer));
	});
});

describe("the title's parts", () => {
	it("says the title was not written", () => {
		assert.strictEqual(new TitleNotWritten({ cause: new Error("x") }).message, "The thread's title could not be written.");
	});

	it("knows the first message, and cleans a title", () => {
		assert.isTrue(isFirstMessage([message("Hi"), message("Hello", "assistant")]));
		assert.isFalse(isFirstMessage([message("Hi"), message("Again")]));
		assert.strictEqual(sanitizeTitle('\n  "Trip plan for Goa."  \nmore'), "Trip plan for Goa");
		assert.strictEqual(sanitizeTitle(`${"word ".repeat(20)}`).length <= 60, true);
		assert.strictEqual(sanitizeTitle("x".repeat(80)), "x".repeat(60));
	});
});
