import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { createRagClient, RagError, type KnowledgeBase, type Rag as RagClient, type Run } from "rag-max-client";
import * as PonderConfig from "../config.ts";

/**
 * RAG Max: the server that reads, indexes and searches workspace documents, and answers
 * questions from them with checked citations. It is another process with its own database;
 * Ponder calls it over HTTP with RAG_URL and RAG_API_KEY (rag-max-client).
 *
 * One workspace is one knowledge base, and a workspace document is a source in it. RAG Max
 * knows API keys and knowledge bases, not people: every caller here checks the person's
 * access to the workspace first (Workspaces.ts) and then asks for that workspace's
 * knowledge base. The model never names one.
 *
 * This is the one place that makes the client. Tests give another one (layerOf).
 */

/** RAG Max did not do what was asked: its error code and its message, which is written for a person. */
export class RagFailed extends Schema.TaggedError<RagFailed>()("RagFailed", {
	code: Schema.String,
	reason: Schema.String,
	retryable: Schema.Boolean,
}) {
	override get message() {
		return this.reason;
	}
}

export class Rag extends Context.Service<
	Rag,
	{
		/** Whether RAG_URL and RAG_API_KEY are set. Without them every call fails with "unavailable". */
		readonly enabled: boolean;
		/** The workspace's knowledge base. Makes no call; it is created when its first source is added. */
		readonly knowledgeBase: (workspaceId: string) => KnowledgeBase;
		/** A run by its id, to read it or to follow its events again. */
		readonly run: (runId: string) => Run;
		/** RAG_ANSWER_MODEL: the answer model to ask for in place of RAG Max's own. None: RAG Max's measured model. */
		readonly answerModel: Option.Option<string>;
	}
>()("ponder/rag/Rag") {}

/** One call of the client as an effect. Interrupting the effect does not stop a run in RAG Max: runs are durable there. */
export const attempt = <A>(call: () => Promise<A>): Effect.Effect<A, RagFailed> =>
	Effect.tryPromise({
		try: call,
		catch: (error) =>
			error instanceof RagError
				? new RagFailed({ code: error.code, reason: error.message, retryable: error.retryable })
				: new RagFailed({ code: "internal", reason: error instanceof Error ? error.message : String(error), retryable: false }),
	});

const of = (client: RagClient, enabled: boolean, answerModel: Option.Option<string>) =>
	Rag.of({ enabled, knowledgeBase: (workspaceId) => client.knowledgeBase(workspaceId), run: (runId) => client.run(runId), answerModel });

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	return Option.match(config.rag, {
		// Every call answers "unavailable" with this reason, so the page can say what to set.
		onNone: () => of(createRagClient({ url: "http://rag-max.invalid", apiKey: "", streamRetries: 0, fetch: () => Promise.reject(new Error("RAG_URL and RAG_API_KEY are not set")) }), false, Option.none()),
		onSome: ({ url, apiKey }) => of(createRagClient({ url, apiKey: Redacted.value(apiKey) }), true, config.ragAnswerModel),
	});
});

export const layer = Layer.effect(Rag, make);

/** For tests: another implementation of the client's interface, such as one in memory. */
export const layerOf = (client: RagClient, answerModel: Option.Option<string> = Option.none()) => Layer.succeed(Rag, of(client, true, answerModel));
