import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { SOURCE_TOOL_SPECS, sourceTools, type AskSourcesOutput, type RunEvent, type SourceTool, type SourceToolName, type SourceToolSpec, type Usage } from "@ragmax/client";
import type { SqlError } from "effect/sql/SqlError";
import * as ObjectStore from "../../files/ObjectStore.ts";
import * as Rag from "../../rag/Rag.ts";
import * as Runs from "../../telemetry/Runs.ts";
import { atLeast } from "../access.ts";
import * as Workspaces from "../Workspaces.ts";
import { documentStore } from "./store.ts";

/**
 * The source tools of a workspace chat: one call of ask_sources, search_sources,
 * read_pages or list_sources, run for the reply's step (workflow/steps.ts). The tools
 * themselves are RAG Max's (@ragmax/client, sourceTools); this binds them to the chat's
 * workspace, checks the asker's access again, and records what the call cost.
 *
 * ask_sources starts a durable run in RAG Max. Its key is the reply's Workflow run and the
 * model's id for the call, so a step that Workflow runs again gets the same run back and
 * never pays for a second answer.
 */

/** The longest an answer takes is a few minutes, with every planner round. */
const ASK_TIMEOUT = "6 minutes";
const TOOL_TIMEOUT = "30 seconds";
/** Run errors that RAG Max caches permanently under the run's key: retrying the same key replays the failure, so ask_sources retries once with a fresh deterministic key. */
const CACHED_RUN_ERRORS = new Set(["model_error", "interrupted"]);
const ASK_RUN_ATTEMPTS = 2;

/** The tools a workspace chat has. Not view_page: a page picture as a tool result needs a model that reads images there. */
export const SOURCE_TOOL_NAMES = ["ask_sources", "search_sources", "read_pages", "list_sources"] as const satisfies ReadonlyArray<SourceToolName>;
export type ChatSourceTool = (typeof SOURCE_TOOL_NAMES)[number];

/**
 * What the model reads of ask_sources: RAG Max's own description, except how to write the
 * question. RAG Max answers the question it is given, in full, so a model that widens the
 * person's question ("and under what conditions or exceptions?") gets a longer answer than the
 * person asked for. The model keeps the person's words and scope, and adds only what earlier
 * messages established when the question depends on them.
 */
export const ASK_SOURCES_DESCRIPTION =
	"Answers a question from the person's sources (their uploaded documents). Returns a finished answer with citations; every quote was " +
	"checked against its page. Use it for any question the sources may answer. Write `question` in the person's own words and keep its " +
	"scope: add no part they did not ask (such as conditions, exceptions or other cases), and no document name they did not give. This tool " +
	'does not see the conversation: when the question depends on earlier messages ("and for the UK?", "what does it cost?"), add only the ' +
	"names, dates and subjects those messages established, so that it stands alone. An answer that is found is shown to the person as it " +
	"is, with its citations, and ends your reply. When the result says `found: false`, the sources do not hold the answer: say so, and do " +
	"not answer from your own knowledge as if it came from the sources.";
const ASK_SOURCES_QUESTION = "The person's question in their own words, with what earlier messages established when it depends on them.";

/** The source tools' names, descriptions and input schemas, as the model reads them: RAG Max's, with Ponder's ask_sources text. */
export function sourceToolSpec(name: ChatSourceTool): SourceToolSpec {
	const spec = SOURCE_TOOL_SPECS[name];
	if (name !== "ask_sources") return spec;
	return { ...spec, description: ASK_SOURCES_DESCRIPTION, inputSchema: { ...spec.inputSchema, properties: { question: { type: "string", description: ASK_SOURCES_QUESTION } } } };
}

export type SourceToolScope = { owner: string; workspaceId: string; threadId: string };
export type SourceToolCall = {
	name: ChatSourceTool;
	input: unknown;
	/** The model's id for the call. */
	toolCallId: string;
	/** The reply's Workflow run: the same when the step runs again. */
	turnKey: string;
};

/** An answer from the documents, as the model reads it in later turns and as the page shows it (web/workspaces/AskSourcesPart.vue). */
export type SourceAnswer = Pick<AskSourcesOutput["answer"], "found" | "text" | "claims" | "missing" | "keyPages"> & {
	/** Set when a second read of the page images gave another answer than the first: the first answer. */
	correctedFrom: string | null;
	/** The chat's workspace, for the page: a citation opens its page there (routes.ts). */
	workspaceId: string;
};

/**
 * What the reply's loop gets (workflow/loop.ts). `failed`: the model reads `output` as the
 * error's text. `completesReply`: ask_sources found an answer, which the page shows as it
 * is, so the reply ends without another model call.
 */
export type SourceToolOutcome = { output: unknown; failed: boolean; completesReply: boolean };

/**
 * What the page shows while an answer is made: the step RAG Max is at, the text so far, and then the answer with
 * its quotes checked, which RAG Max gives before it reads the cited pages a second time. That second read takes
 * several seconds and seldom changes the answer, so the person reads the answer while it runs.
 */
export type SourceAnswerDraft = { text: string } | { stage: string } | { answer: SourceAnswer };

export const runSourceTool = Effect.fn("workspace.source-tool")(function* (scope: SourceToolScope, call: SourceToolCall, onDraft: (draft: SourceAnswerDraft) => void) {
	const access = yield* Workspaces.Workspaces.use((workspaces) => workspaces.accessOf(scope.owner, scope.workspaceId));
	if (!atLeast(access, "ask")) return failed("This chat's workspace can no longer be used.");
	const rag = yield* Rag.Rag;
	// Only the sources of the workspace's Ready documents, in a fixed order, so a step that runs again asks the same.
	const store = documentStore(yield* PgClient.PgClient, yield* ObjectStore.ObjectStore);
	const sources = [...(yield* store.readySources(scope.workspaceId))];
	const shown = (answer: AskSourcesOutput["answer"]): SourceAnswer => ({
		found: answer.found,
		text: answer.text,
		claims: answer.claims,
		missing: answer.missing,
		keyPages: answer.keyPages,
		correctedFrom: answer.verification?.revisedFrom ?? null,
		workspaceId: scope.workspaceId,
	});
	const maxAttempts = call.name === "ask_sources" ? ASK_RUN_ATTEMPTS : 1;
	const executeAttempt = (turnKey: string) => {
		const tool: SourceTool = sourceTools(rag.knowledgeBase(scope.workspaceId), {
			turnKey,
			sources,
			answerModel: Option.getOrUndefined(rag.answerModel),
			searchDeadlineMs: 5_000,
		})[call.name];
		// Once the checked answer is on the page, the steps that follow do not take its place.
		let checked = false;
		const onRunEvent = (event: RunEvent) => {
			if (event.type === "checked") {
				checked = true;
				onDraft({ answer: shown(event.answer) });
			} else if (checked) return;
			else if (event.type === "draft") onDraft({ text: event.text });
			else if (event.type === "step" && event.step.status === "running") onDraft({ stage: event.step.name });
		};
		return Rag.attempt(() => tool.execute(call.input, { toolCallId: call.toolCallId, onRunEvent })).pipe(
			// A server that stops sending, or an answer that never ends, must not hold the reply. The step runs again,
			// and the same key finds the same run.
			Effect.timeoutOrElse({
				duration: call.name === "ask_sources" ? ASK_TIMEOUT : TOOL_TIMEOUT,
				orElse: () => Effect.fail(new Rag.RagFailed({ code: "unavailable", reason: "RAG Max took too long to answer.", retryable: true })),
			}),
		);
	};
	let result: { ok: true; value: Awaited<ReturnType<SourceTool["execute"]>> } | { ok: false; text: string } = { ok: false, text: "The source tool did not run." };
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		const turnKey = attempt === 0 ? call.turnKey : `${call.turnKey}:retry-${attempt}`;
		const retryRun = attempt + 1 < maxAttempts;
		const outcome = yield* executeAttempt(turnKey).pipe(
			Effect.map((value) => ({ status: "ok" as const, value })),
			// What will not go better on the same key is either retried once with a fresh deterministic key (model_error /
			// interrupted) or returned to the model as a tool error. Transport errors (unavailable) still fail the step so
			// Workflow retries on the same key.
			Effect.catchIf(
				(error) => !error.retryable || (call.name === "ask_sources" && CACHED_RUN_ERRORS.has(error.code)),
				(error) => Effect.succeed(error.retryable && retryRun ? { status: "retry" as const } : { status: "failed" as const, text: error.message }),
			),
		);
		if (outcome.status === "retry") continue;
		result = outcome.status === "ok" ? { ok: true, value: outcome.value } : { ok: false, text: outcome.text };
		break;
	}
	if (!result.ok) return failed(result.text);
	const { output, usage, runId, completesReply } = result.value;
	if (call.name === "ask_sources") {
		const { answer, profile } = output as AskSourcesOutput;
		if (usage && runId) yield* recordAnswer({ id: `${Runs.ANSWER_FUNCTION_ID}:${runId}`, user: scope.owner, threadId: scope.threadId }, usage, profile.id, completesReply);
		return { output: shown(answer), failed: false, completesReply } satisfies SourceToolOutcome;
	}
	if (usage) yield* recordSearch({ id: `workspace-search:${call.turnKey}:${call.toolCallId}`, user: scope.owner, threadId: scope.threadId }, usage);
	return { output, failed: false, completesReply: false } satisfies SourceToolOutcome;
});

function failed(text: string): SourceToolOutcome {
	return { output: text, failed: true, completesReply: false };
}

type Spender = { id: string; user: string; threadId: string };

const run = (spender: Spender, usage: Usage, functionId: string, model: string, finishReason: string): Runs.RunRow => ({
	id: spender.id,
	parentId: null,
	threadId: spender.threadId,
	user: spender.user,
	functionId,
	model,
	steps: usage.calls,
	inputTokens: usage.promptTokens,
	outputTokens: usage.completionTokens,
	cachedTokens: 0,
	costUsd: usage.usd,
	durationMs: 0,
	toolCalls: [],
	finishReason,
});

/** A search of the documents, as the app's spend for the asker. */
export const recordSearch = (spender: Spender, usage: Usage): Effect.Effect<void, SqlError, Runs.Runs> =>
	usage.calls === 0
		? Effect.void
		: Runs.Runs.use((runs) => runs.put(run(spender, usage, "workspace-search", usage.byModel.map((model) => model.model).join(", ") || "rag-max", "stop")));

/** An answer from the documents: it is the person's reply, so it costs credits. One row for the run, replaced when the step runs again. */
const recordAnswer = (spender: Spender, usage: Usage, profile: string, endedReply: boolean): Effect.Effect<void, SqlError, Runs.Runs> =>
	usage.calls === 0 ? Effect.void : Runs.Runs.use((runs) => runs.put(run(spender, usage, Runs.ANSWER_FUNCTION_ID, profile, endedReply ? "stop" : "tool-calls")));
