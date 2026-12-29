/**
 * The web's Tools (pack.ts) through the registry that runs them: a search is charged to
 * the reply's person, a page on a private network is never read, and what an admin turned
 * off does not run. Which address waits for the person is in reply-tools.test.ts and
 * trusted-pages.test.ts.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Runs from "../telemetry/Runs.ts";
import { EMPTY_CATALOG } from "../mcp/catalog.ts";
import { builtinTools } from "../tools/test-builtins.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import * as SearchBackend from "./backend.ts";
import { OFFER_WEB_SEARCH, WEB_FETCH, WEB_SEARCH } from "./schema.ts";

/** Runs a planned call, as its step does. */
const run = (name: string, input: unknown) =>
	ToolRegistry.ToolRegistry.use((registry) =>
		registry.executeStep({ tool: "builtin", name, input, once: false, approved: false }, { owner: "ana", threadId: "t1", toolCallId: "call-1" }),
	);

function world(policies: Parameters<typeof builtinTools>[0] = {}) {
	const rows: Runs.RunRow[] = [];
	const queries: string[] = [];
	const layer = builtinTools({
		...policies,
		search: Layer.succeed(
			SearchBackend.SearchBackend,
			SearchBackend.SearchBackend.of({
				name: "fake",
				search: (query) =>
					Effect.sync(() => {
						queries.push(query);
						return { model: "m", results: [{ title: "Sunny", url: "https://w.example", text: "Sunny today" }], inputTokens: 1, outputTokens: 1, costUsd: 0.01 };
					}),
			}),
		),
		runs: Layer.mock(Runs.Runs)({ insert: (row) => Effect.sync(() => void rows.push(row)) }),
	});
	return { rows, queries, layer };
}

describe("the web's Tools", () => {
	it.effect("search, and charge the search to the reply's person", () => {
		const { rows, layer } = world();
		return Effect.gen(function* () {
			assert.deepStrictEqual(yield* run(WEB_SEARCH, { query: "weather" }), {
				ok: true,
				output: { query: "weather", results: [{ n: 1, title: "Sunny", url: "https://w.example", text: "Sunny today" }] },
			});
			assert.deepStrictEqual(
				rows.map(({ user, threadId, costUsd }) => ({ user, threadId, costUsd })),
				[{ user: "ana", threadId: "t1", costUsd: 0.01 }],
			);
		}).pipe(Effect.provide(layer));
	});

	it.effect("never read an address on this machine or a private network", () =>
		Effect.gen(function* () {
			for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/"]) {
				const { output } = yield* run(WEB_FETCH, { url });
				assert.match(JSON.stringify(output), /private network/, url);
			}
		}).pipe(Effect.provide(world().layer)),
	);

	describe("in a chat that answers only from Sources", () => {
		const turn = {
			threadId: "t1",
			owner: "ana",
			python: false,
			web: "off",
			workspaceId: "w1",
			catalog: EMPTY_CATALOG,
			skills: [],
			trustedPages: [],
			sources: true,
			sourcesOnly: true,
		} as const;
		const webOf = (...off: string[]) =>
			ToolRegistry.ToolRegistry.use((registry) => registry.setupForTurn({ ...turn, skills: [], trustedPages: [] }, "Acme Chat")).pipe(
				Effect.map(({ specs, guidance }) => ({ offers: specs.some(({ name }) => name === OFFER_WEB_SEARCH), guidance: guidance.join("\n") })),
				Effect.provide(world({ policies: off.map((toolName) => ({ toolName, enabled: false })) }).layer),
			);

		it.effect("offer a search while the person can turn it on", () =>
			Effect.gen(function* () {
				const { offers, guidance } = yield* webOf();
				assert.isTrue(offers);
				assert.include(guidance, "say that when a search would help");
			}),
		);

		it.effect("offer no search that an admin turned off, and suggest Web only for what it still does", () =>
			Effect.gen(function* () {
				const readOnly = yield* webOf(WEB_SEARCH);
				assert.isFalse(readOnly.offers);
				assert.notInclude(readOnly.guidance, "say that when a search would help");
				assert.include(readOnly.guidance, "but not search");
				const nothing = yield* webOf(WEB_SEARCH, WEB_FETCH);
				assert.isFalse(nothing.offers);
				assert.include(nothing.guidance, "Web search is off in this chat");
				assert.notInclude(nothing.guidance, "message box");
			}),
		);
	});

	it.effect("do not run once an admin turned them off", () => {
		const { queries, layer } = world({ policies: [WEB_SEARCH, WEB_FETCH].map((toolName) => ({ toolName, enabled: false })) });
		return Effect.gen(function* () {
			assert.deepInclude(yield* run(WEB_SEARCH, { query: "weather" }), { ok: false, refused: true });
			assert.deepInclude(yield* run(WEB_FETCH, { url: "https://w.example" }), { ok: false, refused: true });
			assert.deepStrictEqual(queries, []);
		}).pipe(Effect.provide(layer));
	});
});
