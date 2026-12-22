import * as PgClient from "@effect/sql-pg/PgClient";
import { assert, describe, it } from "@effect/vitest";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import type { UIMessage } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as OpenRouterKey from "./openrouter/OpenRouterKey.ts";
import { ReplySuggestions, layer as replySuggestionsLayer, sanitizeSuggestions, turnToSuggestFor } from "./reply-suggestions.ts";
import * as Settings from "./settings/Settings.ts";
import * as Threads from "./threads/Threads.ts";
import * as ThreadRuns from "./workflow/runs.ts";

const message = (role: "user" | "assistant", parts: UIMessage["parts"], metadata?: unknown): UIMessage => ({
	id: `${role}-1`,
	role,
	parts,
	...(metadata !== undefined && { metadata }),
});
const text = (value: string) => [{ type: "text" as const, text: value }];
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };

describe("sanitizeSuggestions", () => {
	it("keeps one line each, without quotes, numbering or repeats, at most three", () => {
		assert.deepStrictEqual(sanitizeSuggestions(['1. "Show an example"\nmore', "show an example", "", "- Compare the two", "Why?", "What next?"]), [
			"Show an example",
			"Compare the two",
			"Why?",
		]);
	});
});

describe("turnToSuggestFor", () => {
	it("gives no turn for a reply to deep research, or one that waits for an approval", () => {
		const asked = message("user", text("Research solar panels"), { web: "research" });
		assert.strictEqual(turnToSuggestFor([asked, message("assistant", text("Here is the report."))]), null);
		const waiting = message("assistant", [{ type: "tool-connector_call", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "a1" } }] as UIMessage["parts"]);
		assert.strictEqual(turnToSuggestFor([message("user", text("Create the issue")), waiting]), null);
	});

	it("names the model that wrote the reply; under Auto, the one Auto picked", () => {
		const asked = message("user", text("Tell me about tides"));
		const chatModel = (metadata: unknown) => turnToSuggestFor([asked, message("assistant", text("Tides follow the moon."), metadata)])?.chatModel;
		assert.strictEqual(chatModel({ model: "z-ai/glm-5.3" }), "z-ai/glm-5.3");
		assert.strictEqual(chatModel({ model: "openrouter/auto", answeredBy: "anthropic/claude-haiku-5.5" }), "anthropic/claude-haiku-5.5");
		assert.strictEqual(chatModel({ model: "openrouter/auto" }), undefined);
	});
});

describe("a workspace chat on Sources only", () => {
	it.effect("gets no suggestions, not even ones saved before", () => {
		const saved = Object.assign(() => Effect.succeed([{ message_id: "assistant-1", suggestions: ["Ask about spring tides"] }]), {}) as unknown as PgClient.PgClient;
		const threads = Threads.Threads.of({
			version: () => Effect.succeed(Option.some({ updatedAt: new Date(0), workspaceId: "w1" })),
			load: () => Effect.succeed([message("user", text("Tell me about tides"), { web: "off" }), message("assistant", text("Tides follow the moon."))]),
		} as unknown as Threads.Threads["Service"]);
		const testLayer = replySuggestionsLayer.pipe(
			Layer.provide(
				Layer.mergeAll(
					Layer.succeed(PgClient.PgClient, saved),
					Layer.succeed(Threads.Threads, threads),
					Layer.succeed(ThreadRuns.ThreadRuns, {} as ThreadRuns.ThreadRuns["Service"]),
					Layer.succeed(Settings.Settings, {} as Settings.Settings["Service"]),
					Layer.succeed(OpenRouterKey.OpenRouterKey, {} as OpenRouterKey.OpenRouterKey["Service"]),
				),
			),
		);
		return Effect.gen(function* () {
			const service = yield* ReplySuggestions;
			assert.isTrue(Option.isNone(yield* service.latest("t1", "u1")));
			assert.isTrue(Option.isNone(yield* service.suggest("t1", "u1")));
		}).pipe(Effect.provide(testLayer));
	});
});

describe("ReplySuggestions.suggest", () => {
	it.effect("retries without disabling reasoning when the endpoint says reasoning is mandatory", () => {
		const optionsSeen: Array<{ reasoning?: unknown }> = [];
		const provider = ((_: string, options: { reasoning?: unknown }) => {
			optionsSeen.push(options);
			return new MockLanguageModelV4({
				doStream: async () => {
					if (options.reasoning) throw new Error("Reasoning is mandatory for this endpoint and cannot be disabled.");
					return {
						stream: simulateReadableStream({
							chunks: [
								{ type: "text-start", id: "t1" },
								{ type: "text-delta", id: "t1", delta: JSON.stringify({ suggestions: ["Ask about spring tides", "Explain lunar gravity"] }) },
								{ type: "text-end", id: "t1" },
								{ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
							],
						}),
					};
				},
			});
		}) as unknown as OpenRouterProvider;
		const sql = Object.assign(() => Effect.succeed([]), {}) as unknown as PgClient.PgClient;
		const threads = Threads.Threads.of({
			version: () => Effect.succeed(Option.some("v1")),
			load: () =>
				Effect.succeed([message("user", text("Tell me about tides")), message("assistant", text("Tides follow the moon."), { model: "test/mandatory-reasoning-suggest" })]),
			scheduleOf: () => Effect.succeed(Option.none()),
		} as unknown as Threads.Threads["Service"]);
		const runs = ThreadRuns.ThreadRuns.of({
			latest: () =>
				Effect.succeed(Option.some({ threadId: "t1", runId: "r1", model: "test/mandatory-reasoning-suggest", finished: true, cancelled: false, failed: false, continued: null })),
		} as unknown as ThreadRuns.ThreadRuns["Service"]);
		const settings = Settings.Settings.of({
			get: Effect.succeed({ suggestionsModel: "test/mandatory-reasoning-suggest", suggestionsUseChatModel: true }),
		} as unknown as Settings.Settings["Service"]);
		const keys = OpenRouterKey.OpenRouterKey.of({
			provider: Effect.succeed(provider),
		} as unknown as OpenRouterKey.OpenRouterKey["Service"]);
		const testLayer = replySuggestionsLayer.pipe(
			Layer.provide(
				Layer.mergeAll(
					Layer.succeed(PgClient.PgClient, sql),
					Layer.succeed(Threads.Threads, threads),
					Layer.succeed(ThreadRuns.ThreadRuns, runs),
					Layer.succeed(Settings.Settings, settings),
					Layer.succeed(OpenRouterKey.OpenRouterKey, keys),
				),
			),
		);
		return Effect.gen(function* () {
			const service = yield* ReplySuggestions;
			const found = yield* service.suggest("t1", "u1");
			assert.deepStrictEqual(Option.getOrUndefined(found), { messageId: "assistant-1", suggestions: ["Ask about spring tides", "Explain lunar gravity"] });
			assert.deepStrictEqual(
				optionsSeen.map((seen) => Boolean(seen.reasoning)),
				[true, false],
			);
		}).pipe(Effect.provide(testLayer));
	});
});
