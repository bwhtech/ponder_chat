import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as PonderConfig from "../config.ts";
import * as Credits from "../credits/Credits.ts";
import * as ConnectorStore from "../mcp/ConnectorStore.ts";
import * as OpenRouter from "../openrouter/OpenRouter.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import { requestProblem } from "../runtime/Http.ts";
import * as Runs from "../telemetry/Runs.ts";
import { OutOfCredits } from "../workflow/replies.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";

/**
 * Dictation: a recording from the message box becomes text, which the person edits before
 * they send it. The speech model (PONDER_SPEECH_MODEL) is called on a Zero Data Retention
 * endpoint, like every model call, and costs the person credits. The recording is held in
 * memory for the call only: it is never stored, and neither it nor its text is logged.
 */

/** OpenRouter takes at most 25 MB of JSON, and base64 makes the recording a third larger. */
export const MAX_RECORDING_BYTES = 15 * 1024 * 1024;
/** OpenRouter's providers give up after 60 seconds. */
const TIMEOUT = "60 seconds";
/** The names sent with a recording: Groq takes 224 tokens, and a token is at least a byte. */
const MAX_NAMES_BYTES = 224;
/** Groq first, as the other private endpoints of the default model ignore the names. They still answer when Groq cannot. */
const PROVIDER = { ...OpenRouter.privateRoutingBody, order: ["groq"] };

/**
 * What browsers record, as OpenRouter names it: Chrome webm, Firefox ogg, Safari m4a. Read from
 * the recording's first bytes, since Firefox leaves the type out once a recording has stopped.
 */
function formatOf(audio: Uint8Array) {
	const start = Buffer.from(audio.subarray(0, 8)).toString("latin1");
	if (start.startsWith("\x1a\x45\xdf\xa3")) return "webm";
	if (start.startsWith("OggS")) return "ogg";
	if (start.endsWith("ftyp")) return "m4a";
	return undefined;
}

export class RecordingRefused extends Schema.TaggedError<RecordingRefused>()("RecordingRefused", {}) {
	override get message() {
		return "This recording can't be read.";
	}
}

/** The speech model did not answer with text: its HTTP status, or none when it could not be reached or took too long. Never its answer. */
export class DictationFailed extends Schema.TaggedError<DictationFailed>()("DictationFailed", {
	status: Schema.optional(Schema.Number),
}) {
	override get message() {
		return "The recording could not be turned into text. Try again.";
	}
}

/** Lenient about usage, as search is: only the text is needed. */
const count = Schema.optional(Schema.NullOr(Schema.Number));
const Transcription = Schema.Struct({
	text: Schema.String,
	usage: Schema.optional(Schema.NullOr(Schema.Struct({ cost: count, input_tokens: count, output_tokens: count }))),
});
const decodeTranscription = Schema.decodeUnknownOption(Transcription);

export const transcribe = Effect.fn("Dictation.transcribe")(function* (person: { id: string; name: string }, audio: Uint8Array) {
	const format = formatOf(audio);
	if (!format) return yield* new RecordingRefused();
	const started = yield* Clock.currentTimeMillis;
	const status = yield* Credits.Credits.use((credits) => credits.status(person.id));
	if (status.remaining <= 0)
		return yield* new OutOfCredits({ hours: Math.max(1, Math.ceil((new Date(status.resetsAt).getTime() - started) / 3_600_000)), org: status.orgLimitReached });

	const { speechModel: model } = yield* PonderConfig.PonderConfig;
	const { text, usage } = yield* ask(model, audio, format, yield* namesFor(person));
	yield* Runs.Runs.use((runs) =>
		Effect.flatMap(Clock.currentTimeMillis, (now) =>
			runs.insert({
				id: randomUUID(),
				parentId: null,
				threadId: null,
				user: person.id,
				functionId: Runs.DICTATION_FUNCTION_ID,
				model,
				steps: 1,
				inputTokens: usage?.input_tokens ?? 0,
				outputTokens: usage?.output_tokens ?? 0,
				cachedTokens: 0,
				costUsd: usage?.cost ?? null,
				durationMs: now - started,
				toolCalls: [],
				finishReason: "stop",
			}),
		),
	);
	// The model writes a pause before the first word, or a silent recording, as a lone "." or "...".
	return text.trim().replace(/^(?:[.,…]+(?:\s+|$))+/, "");
});

/** The names a person is likely to say, for the model to spell right: their own, their workspaces' and their connectors'. */
const namesFor = Effect.fnUntraced(function* (person: { id: string; name: string }) {
	const [workspaces, connections] = yield* Effect.all(
		[Workspaces.Workspaces.use((all) => all.list(person.id)), ConnectorStore.ConnectorStore.use((store) => store.connectionsForReply(person.id))],
		{ concurrency: "unbounded" },
	);
	let names = "";
	for (const name of new Set([person, ...workspaces, ...connections].map((named) => named.name.trim()))) {
		const longer = names ? `${names}, ${name}` : name;
		if (Buffer.byteLength(longer) <= MAX_NAMES_BYTES) names = longer;
	}
	return names;
});

const ask = Effect.fnUntraced(function* (model: string, audio: Uint8Array, format: string, names: string) {
	const openRouter = yield* OpenRouter.OpenRouter;
	const client = yield* HttpClient.HttpClient;
	const key = yield* OpenRouterKey.OpenRouterKey.use((keys) => keys.key);
	const request = HttpClientRequest.post(openRouter.url("v1/audio/transcriptions")).pipe(
		HttpClientRequest.bearerToken(key),
		// JSON, not a form: OpenRouter documents `provider`, which holds the privacy rule, as an object.
		HttpClientRequest.bodyJsonUnsafe({ model, input_audio: { data: Buffer.from(audio).toString("base64"), format }, prompt: names, provider: PROVIDER }),
	);
	const failed = (problem: string, status?: number) => Effect.andThen(Effect.logWarning("dictation:", problem), Effect.fail(new DictationFailed({ status })));
	// The timeout covers the answer and the reading of its body.
	const answer = yield* Effect.gen(function* () {
		const response = yield* client.execute(request);
		return { status: response.status, body: Option.flatMap(yield* response.json.pipe(Effect.option), decodeTranscription) };
	}).pipe(Effect.timeout(TIMEOUT), Effect.catchTags({ HttpClientError: (error) => failed(requestProblem(error)), TimeoutError: (error) => failed(requestProblem(error)) }));
	if (answer.status < 200 || answer.status >= 300) return yield* failed(`HTTP ${answer.status}`, answer.status);
	if (Option.isNone(answer.body)) return yield* failed("the answer has no text", answer.status);
	return answer.body.value;
});
