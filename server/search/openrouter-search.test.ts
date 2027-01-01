/**
 * web_search on OpenRouter (openrouter-search.ts), and the backend that SEARCH_BACKEND
 * picks (backend.ts). OpenRouter is a fake HttpClient: it answers each test's Chat
 * Completions call, and keeps the request it was sent.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import * as PonderConfig from "../config.ts";
import * as OpenRouter from "../openrouter/OpenRouter.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Backend from "./backend.ts";
import { SearchFailed } from "./backend.ts";

type Answer = (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<Response, HttpClientError.HttpClientError>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The backend on a fake OpenRouter that answers with `answer`. `env` is the server's environment. */
function world(answer: Answer, env: Record<string, string> = {}) {
	const requests: { url: string; authorization: string | undefined; body: unknown }[] = [];
	const client = HttpClient.make((request) => {
		const body: unknown = request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : undefined;
		requests.push({ url: request.url, authorization: request.headers.authorization, body });
		return Effect.map(answer(request), (response) => HttpClientResponse.fromWeb(request, response));
	});
	const key = OpenRouterKey.OpenRouterKey.of({
		key: Effect.succeed("sk-test"),
		provider: Effect.die("unused"),
		status: Effect.die("unused"),
		check: () => Effect.die("unused"),
		save: () => Effect.die("unused"),
	});
	const http = Layer.succeed(HttpClient.HttpClient, client);
	const config = PonderConfig.layerFromEnv({ OPENROUTER_BASE_URL: "http://fake.test/api", PONDER_SEARCH_MODEL: "test/search-model", ...env });
	const services = Layer.mergeAll(OpenRouter.layer.pipe(Layer.provide(Layer.merge(http, config))), http, config, Layer.succeed(OpenRouterKey.OpenRouterKey, key));
	return { requests, layer: Backend.layer.pipe(Layer.provide(services)) };
}

const search = (query: string) => Backend.SearchBackend.use((backend) => backend.search(query));

const citation = (url: string, title?: string | null, content?: string | null) => ({ type: "url_citation", url_citation: { url, title, content } });
const completion = (annotations: unknown[], extra: Record<string, unknown> = {}) => ({ model: "test/answered-by", choices: [{ message: { annotations } }], ...extra });

describe("the OpenRouter search backend", () => {
	it.effect("asks for one Exa search with the query, and gives each cited page once", () => {
		const { requests, layer } = world(() =>
			Effect.succeed(
				json(
					completion(
						[
							citation("https://a.example/1", "First", "x".repeat(5_000)),
							{ type: "file", url_citation: null },
							citation("https://a.example/1", "Again", "dup"),
							citation("https://b.example/2", null, null),
							{ type: "url_citation", url_citation: { url: null } },
							{ type: "url_citation" },
						],
						{ usage: { cost: 0.0123, prompt_tokens: 40, completion_tokens: 2 } },
					),
				),
			),
		);
		return Effect.gen(function* () {
			const backend = yield* Backend.SearchBackend;
			assert.strictEqual(backend.name, "openrouter");
			const reply = yield* backend.search("best ramen in Pune");
			assert.deepStrictEqual(reply.results, [
				{ title: "First", url: "https://a.example/1", text: "x".repeat(3_000) },
				{ title: "https://b.example/2", url: "https://b.example/2", text: "" },
			]);
			assert.deepStrictEqual(
				{ cost: reply.costUsd, model: reply.model, input: reply.inputTokens, output: reply.outputTokens },
				{ cost: 0.0123, model: "test/answered-by", input: 40, output: 2 },
			);

			const [request] = requests;
			assert.strictEqual(request?.url, "http://fake.test/api/v1/chat/completions");
			assert.strictEqual(request?.authorization, "Bearer sk-test");
			const body = request?.body as {
				model: string;
				messages: { role: string; content: string }[];
				tools: unknown[];
				usage: unknown;
				max_tokens?: number;
				reasoning?: unknown;
				provider?: unknown;
			};
			assert.strictEqual(body.model, "test/search-model");
			assert.deepStrictEqual(body.messages.at(-1), { role: "user", content: "best ramen in Pune" });
			assert.deepStrictEqual(body.tools, [{ type: "openrouter:web_search", parameters: { engine: "exa", max_results: 6, max_uses: 1 } }]);
			assert.deepStrictEqual(body.usage, { include: true });
			assert.strictEqual(body.max_tokens, 64);
			assert.deepStrictEqual(body.reasoning, { effort: "none" });
			assert.deepStrictEqual(body.provider, { zdr: true, data_collection: "deny", sort: "throughput" });
		}).pipe(Effect.provide(layer));
	});

	it.effect("retries without disabling reasoning when the search endpoint requires reasoning", () => {
		let calls = 0;
		const { requests, layer } = world(
			() =>
				Effect.succeed(
					calls++ === 0
						? json({ error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." } }, 400)
						: json(completion([citation("https://a.example/1", "First", "body")])),
				),
			{ PONDER_SEARCH_MODEL: "test/mandatory-reasoning-search" },
		);
		return Effect.gen(function* () {
			const reply = yield* search("test query");
			assert.strictEqual(reply.results.length, 1);
			assert.strictEqual(requests.length, 2);
			assert.deepStrictEqual((requests[0]?.body as { reasoning?: unknown } | undefined)?.reasoning, { effort: "none" });
			assert.isUndefined((requests[1]?.body as { reasoning?: unknown } | undefined)?.reasoning);
		}).pipe(Effect.provide(layer));
	});

	it.effect("reads an answer with no choices, usage or model as no results at no known cost", () =>
		Effect.gen(function* () {
			for (const answer of [
				{},
				{ choices: null, usage: null, model: null },
				{ choices: [] },
				{ choices: [{ message: null }] },
				{ choices: [{ message: { annotations: null } }] },
			]) {
				const reply = yield* search("q").pipe(Effect.provide(world(() => Effect.succeed(json(answer))).layer));
				assert.deepStrictEqual(reply, { results: [], costUsd: null, model: "test/search-model", inputTokens: 0, outputTokens: 0 });
			}
		}),
	);

	it.effect("takes an answer that is not JSON, or not of the shape, as an empty one", () =>
		Effect.gen(function* () {
			const notJson = world(() => Effect.succeed(new Response("<html>ok</html>", { status: 200 })));
			assert.deepStrictEqual((yield* search("q").pipe(Effect.provide(notJson.layer))).results, []);
			const wrongShape = world(() => Effect.succeed(json({ choices: "many" })));
			assert.deepStrictEqual((yield* search("q").pipe(Effect.provide(wrongShape.layer))).results, []);
		}),
	);

	it.effect("fails with the status, never the answer, when OpenRouter refuses or reports an error", () =>
		Effect.gen(function* () {
			const refused = yield* search("secret query").pipe(Effect.provide(world(() => Effect.succeed(json({ error: { message: "secret query is bad" } }, 402))).layer), Effect.flip);
			assert.instanceOf(refused, SearchFailed);
			assert.strictEqual(refused.status, 402);
			assert.strictEqual(refused.message, "The openrouter search failed (402).");
			assert.notInclude(refused.message, "secret");

			// A 200 that carries an error is a failure too.
			const inBody = yield* search("q").pipe(Effect.provide(world(() => Effect.succeed(json({ error: { message: null } }))).layer), Effect.flip);
			assert.instanceOf(inBody, SearchFailed);
			assert.strictEqual(inBody.status, 200);

			const redirect = yield* search("q").pipe(Effect.provide(world(() => Effect.succeed(new Response(null, { status: 302 }))).layer), Effect.flip);
			assert.instanceOf(redirect, SearchFailed);
			assert.strictEqual(redirect.status, 302);
		}),
	);

	it.effect("fails with the cause and no status when OpenRouter can't be reached", () =>
		Effect.gen(function* () {
			const down = new Error("connect ECONNREFUSED");
			const { layer } = world((request) => Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause: down }) })));
			const failed = yield* search("q").pipe(Effect.provide(layer), Effect.flip);
			assert.instanceOf(failed, SearchFailed);
			assert.isUndefined(failed.status);
			assert.strictEqual(failed.cause, down);
			assert.strictEqual(failed.message, "The openrouter search failed.");
		}),
	);

	it.effect("gives up after 45 seconds", () =>
		Effect.gen(function* () {
			const { layer } = world(() => Effect.never);
			const fiber = yield* search("q").pipe(Effect.provide(layer), Effect.flip, Effect.forkChild);
			yield* TestClock.adjust("46 seconds");
			const failed = yield* Fiber.join(fiber);
			assert.instanceOf(failed, SearchFailed);
			assert.isUndefined(failed.status);
			assert.isDefined(failed.cause);
		}),
	);
});

describe("SEARCH_BACKEND", () => {
	it.effect("an unknown backend starts, and each search dies naming the backends there are", () =>
		Effect.gen(function* () {
			const { layer } = world(() => Effect.die("never asked"), { SEARCH_BACKEND: "brave" });
			const backend = yield* Backend.SearchBackend.pipe(Effect.provide(layer));
			assert.strictEqual(backend.name, "brave");
			const exit = yield* Effect.exit(backend.search("q"));
			assert.isTrue(Exit.isFailure(exit));
			assert.match(String(Exit.isFailure(exit) ? exit.cause : ""), /SEARCH_BACKEND "brave" is not one of: openrouter/);
		}),
	);

	it("says a failure without a status in words", () => {
		assert.strictEqual(new SearchFailed({ backend: "x" }).message, "The x search failed.");
		assert.strictEqual(new SearchFailed({ backend: "x", status: 500 }).message, "The x search failed (500).");
	});
});
