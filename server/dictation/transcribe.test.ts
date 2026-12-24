/** Dictation (transcribe.ts) on a fake OpenRouter: an HttpClient that keeps each request and answers it. */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as PonderConfig from "../config.ts";
import * as Credits from "../credits/Credits.ts";
import * as ConnectorStore from "../mcp/ConnectorStore.ts";
import * as OpenRouter from "../openrouter/OpenRouter.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Runs from "../telemetry/Runs.ts";
import { expected } from "../test-json.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";
import { transcribe } from "./transcribe.ts";

function world(answer: Response, remaining = 10) {
	const requests: { url: string; body: unknown }[] = [];
	const rows: Runs.RunRow[] = [];
	const http = Layer.succeed(
		HttpClient.HttpClient,
		HttpClient.make((request) => {
			const body: unknown = request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : undefined;
			requests.push({ url: request.url, body });
			return Effect.succeed(HttpClientResponse.fromWeb(request, answer.clone()));
		}),
	);
	const config = PonderConfig.layerFromEnv({ OPENROUTER_BASE_URL: "http://fake.test/api", PONDER_SPEECH_MODEL: "test/speech" });
	const layer = Layer.mergeAll(
		OpenRouter.layer.pipe(Layer.provide(Layer.merge(http, config))),
		http,
		config,
		Layer.succeed(OpenRouterKey.OpenRouterKey, expected<OpenRouterKey.OpenRouterKey["Service"]>({ key: Effect.succeed("sk-test") })),
		Layer.succeed(
			Credits.Credits,
			expected<Credits.Credits["Service"]>({ status: () => Effect.succeed({ limit: 10, used: 0, remaining, resetsAt: "2026-12-07T00:00:00.000Z", extra: 0, request: null }) }),
		),
		Layer.succeed(
			Workspaces.Workspaces,
			expected<Workspaces.Workspaces["Service"]>({ list: () => Effect.succeed([{ name: "Shishughar" }, { name: "बिक्री ".repeat(20) }, { name: "Payroll" }]) }),
		),
		Layer.succeed(
			ConnectorStore.ConnectorStore,
			expected<ConnectorStore.ConnectorStore["Service"]>({ connectionsForReply: () => Effect.succeed([{ name: "Linear" }, { name: "Payroll" }]) }),
		),
		Layer.succeed(Runs.Runs, expected<Runs.Runs["Service"]>({ insert: (run: Runs.RunRow) => Effect.sync(() => void rows.push(run)) })),
	);
	return { requests, rows, layer };
}

const recording = (start: string) => new Uint8Array(Buffer.from(start, "latin1"));
const ANA = { id: "ana", name: "Ana" };
const WEBM = recording("\x1a\x45\xdf\xa3");

describe("dictation", () => {
	it.effect("sends the recording to a private endpoint, with the names that fit, and charges the person what it cost", () => {
		const { requests, rows, layer } = world(Response.json({ text: " Hello there. ", usage: { cost: 0.00002 } }));
		return Effect.gen(function* () {
			assert.strictEqual(yield* transcribe(ANA, WEBM), "Hello there.");
			assert.deepStrictEqual(requests, [
				{
					url: "http://fake.test/api/v1/audio/transcriptions",
					body: {
						model: "test/speech",
						input_audio: { data: "GkXfow==", format: "webm" },
						prompt: "Ana, Shishughar, Payroll, Linear",
						provider: { zdr: true, data_collection: "deny", order: ["groq"] },
					},
				},
			]);
			assert.deepStrictEqual(
				rows.map((run) => [run.user, run.functionId, run.costUsd]),
				[["ana", "dictation", 0.00002]],
			);
		}).pipe(Effect.provide(layer));
	});

	it.effect("leaves out the dots written for a pause, and keeps a word that starts with one", () =>
		Effect.gen(function* () {
			for (const [text, words] of [
				[" .  how is the weather.", "how is the weather."],
				[" ...", ""],
				[".NET is a framework.", ".NET is a framework."],
			])
				assert.strictEqual(yield* transcribe(ANA, WEBM).pipe(Effect.provide(world(Response.json({ text })).layer)), words);
		}),
	);

	it.effect("tells Firefox's and Safari's recordings from their first bytes, and refuses any other file", () => {
		const { requests, layer } = world(Response.json({ text: "Hello" }));
		return Effect.gen(function* () {
			yield* transcribe(ANA, recording("OggS\0\x02\0\0"));
			yield* transcribe(ANA, recording("\0\0\0\x1cftypiso5"));
			assert.strictEqual((yield* Effect.flip(transcribe(ANA, recording("RIFF"))))._tag, "RecordingRefused");
			assert.deepStrictEqual(
				requests.map(({ body }) => expected<{ input_audio: { format: string } }>(body).input_audio.format),
				["ogg", "m4a"],
			);
		}).pipe(Effect.provide(layer));
	});

	it.effect("calls no model for a person with no credits left", () => {
		const { requests, layer } = world(Response.json({ text: "Hello" }), 0);
		return Effect.gen(function* () {
			assert.strictEqual((yield* Effect.flip(transcribe(ANA, WEBM)))._tag, "OutOfCredits");
			assert.deepStrictEqual(requests, []);
		}).pipe(Effect.provide(layer));
	});

	it.effect("fails, and charges nothing, when OpenRouter refuses", () => {
		const { rows, layer } = world(Response.json({ error: { message: "No endpoint" } }, { status: 404 }));
		return Effect.gen(function* () {
			assert.strictEqual((yield* Effect.flip(transcribe(ANA, WEBM)))._tag, "DictationFailed");
			assert.deepStrictEqual(rows, []);
		}).pipe(Effect.provide(layer));
	});
});
