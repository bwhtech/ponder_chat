import type { ToolCallPart } from "ai";

/**
 * What the reply's workflow code sees of the built-in Tools (ToolRegistry.ts): plain data
 * that a step's result can hold. Types only, with no imports but types: the workflow's
 * bundle is evaluated again at every resume, so it must not load Node, Postgres, Effect,
 * zod or the AI SDK.
 */

/**
 * What planning a reply's next calls needs from the earlier calls of a Tool. The workflow
 * strips the conversation down to it before the planning step, so a step never carries
 * the whole chat.
 */
export type PlanContextRule = {
	/** Which of the Tool's calls to keep: none, those since the person's last message, or all. */
	readonly calls: "none" | "turn" | "all";
	/** Keep a kept call's input. Without it the input is empty. */
	readonly keepCallInput: boolean;
	/** The parts of a JSON result to keep, such as "results[].url". */
	readonly keepResultPaths?: readonly string[];
	/** Keep that a call has a result, without what it holds. */
	readonly keepResultMarker?: boolean;
};

/** A built-in Tool's call that runs in a durable step of its own. */
export type BuiltinStepCall = {
	readonly tool: "builtin";
	readonly name: string;
	/** As the model gave it. The step checks it again. */
	readonly input: unknown;
	/** The step must never run again: a second run could send the email twice. */
	readonly once: boolean;
	/** The person approved this call. */
	readonly approved: boolean;
};

/** Whose reply a call belongs to: from the reply, never from the model. */
export type ToolStepContext = { readonly owner: string; readonly threadId: string; readonly workspaceId?: string; readonly toolCallId: string };

/** A step's result. `refused`: the call did not run, and `output` says why. */
export type BuiltinStepOutcome = { readonly ok: true; readonly output: unknown } | { readonly ok: false; readonly output: string; readonly refused?: boolean };

/** What the planning step decided for one tool call, parameterized by its step payload. */
export type PlannedToolCall<TStep> =
	| { call: ToolCallPart; ask: true; answers?: true }
	| { call: ToolCallPart; ask: false; step: TStep }
	| { call: ToolCallPart; ask: false; outcome: { output: unknown; failed: boolean; invalid?: boolean } };

/** What the planning step decided for one call of a built-in Tool. */
export type BuiltinPlannedCall = PlannedToolCall<BuiltinStepCall>;
