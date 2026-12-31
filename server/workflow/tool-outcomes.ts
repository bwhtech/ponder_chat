import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import type { ChatSourceTool, SourceToolScope } from "../workspaces/documents/source-tools.ts";
import type { RunPythonInput } from "../python/schema.ts";
import type { BuiltinStepCall, PlanContextRule } from "../tools/workflow-types.ts";

/**
 * Tool calls as the reply's workflow code sees them (loop.ts): their outcomes, and the
 * calls that run in a step of their own. Types and plain functions only, with no imports
 * but types: the workflow's bundle is evaluated again at every resume, so it must not
 * load zod, the AI SDK or the tools' libraries (tool-calls.ts and reply-tools.ts run in
 * steps).
 */

/**
 * A tool call's outcome: what the model reads, and what the page shows. An invalid call
 * never ran, and the page already shows its error. `start` and `end` are the workflow's
 * clock (the time of the events delivered before and after the call), for its span.
 */
export type ToolOutcome = {
	call: ToolCallPart;
	output: unknown;
	failed: boolean;
	invalid?: boolean;
	/** A call that did not run, such as an approved one with a signature that is not valid, or one of a Tool that is off now. The page shows why. */
	refused?: boolean;
	/** ask_sources found an answer: the page shows it as it is, and the reply ends without another model call (loop.ts). */
	completesReply?: boolean;
	start: number;
	end: number;
};

/** An `execute_tool` span of a call the loop ran, sent by a step (tool-spans.ts): workflow code can't send spans. */
export type ToolSpan = { name: string; callId: string; start: number; end: number; failed: boolean };

/**
 * A call that runs in a durable step of its own, so a model call that runs again never
 * runs it again: the tool's `execute` (reply-tools.ts) checks the input and gives this,
 * and the workflow runs the step (loop.ts). Plain data: it is a step's result. A Tool of
 * the registry (tools/ToolRegistry.ts) has "builtin" as its `tool`, whatever its name.
 */
export type StepCall =
	| BuiltinStepCall
	| { tool: "run_python"; input: RunPythonInput }
	| { tool: "sources"; name: ChatSourceTool; input: unknown; scope: SourceToolScope }
	| { tool: "connector_call"; connectionId: string; toolName: string; input: unknown; approved: boolean }
	| { tool: "connector_skill"; connectionId: string; uri: string; file?: string };

/** What a tool's `execute` gives for a call that runs in its own step. */
export type StepRequest = { stepRequest: StepCall };

export function isStepRequest(output: unknown): output is StepRequest {
	return typeof output === "object" && output !== null && "stepRequest" in output;
}

/**
 * What the planning step decided for one call (planToolCallsStep): ask the person first
 * (`answers`: the call is the question, and their answer is its result: ask_user), run it in its own step, or its outcome already (an invalid call, a failed check, or a
 * tool that needs no step).
 */
export type PlannedCall =
	| { call: ToolCallPart; ask: true; answers?: true }
	| { call: ToolCallPart; ask: false; step: StepCall }
	| { call: ToolCallPart; ask: false; outcome: Pick<ToolOutcome, "output" | "failed" | "invalid"> };

export function errorText(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

/** The spans of the calls that ran: not an invalid call, nor one that was refused. The name is the tool the model called, such as connector_call: never a connector's own tool. */
export function toolSpans(outcomes: ToolOutcome[]): ToolSpan[] {
	return outcomes
		.filter(({ invalid, refused }) => !invalid && !refused)
		.map(({ call, start, end, failed }) => ({ name: call.toolName, callId: call.toolCallId, start, end, failed }));
}

/** The tool message that gives the model the outcomes. */
export function toolMessage(outcomes: ToolOutcome[], denied: ToolCallPart[] = []): ModelMessage[] {
	const content: ToolResultPart[] = [
		...outcomes.map(({ call, output, failed }) => ({
			type: "tool-result" as const,
			toolCallId: call.toolCallId,
			toolName: call.toolName,
			output: failed ? { type: "error-text" as const, value: String(output) } : modelOutput(output),
		})),
		...denied.map((call) => ({ type: "tool-result" as const, toolCallId: call.toolCallId, toolName: call.toolName, output: { type: "execution-denied" as const } })),
	];
	return content.length ? [{ role: "tool", content }] : [];
}

/** The outcomes as the page shows them, as WorkflowAgent wrote them. */
export function outcomeParts(outcomes: ToolOutcome[]): ModelCallStreamPart[] {
	return outcomes
		.filter(({ invalid }) => !invalid)
		.map(
			({ call, output, failed }) =>
				(failed
					? { type: "tool-error", toolCallId: call.toolCallId, toolName: call.toolName, input: call.input, error: output }
					: { type: "tool-result", toolCallId: call.toolCallId, toolName: call.toolName, input: call.input, output }) as ModelCallStreamPart,
		);
}

function modelOutput(output: unknown): ToolResultPart["output"] {
	if (typeof output === "string") return { type: "text", value: output };
	return { type: "json", value: (output ?? null) as never };
}

/**
 * The rules of a run whose ToolSetup was saved before it had `planContext`: what the loop
 * kept then. Without them a call that the person approved would not find its approval, and
 * one that ran already would not be known to have run.
 */
const LEGACY_PLAN_CONTEXT: Readonly<Record<string, PlanContextRule>> = {
	connector_call: { calls: "all", keepCallInput: true, keepResultMarker: true },
	web_search: { calls: "turn", keepCallInput: false, keepResultPaths: ["results[].url"] },
};

/**
 * Strips the conversation down to what planning the next calls reads (planToolCallsStep),
 * so a planning step never carries the whole chat with its artifacts and files. Each
 * Tool's rule says what of its calls and results stays (PlanContextRule); a Tool with no
 * rule leaves nothing. What the person answered to approvals always stays, and the
 * person's last message stays without its text: it is where the turn starts.
 */
export function planContextMessages(messages: ModelMessage[], rules: Readonly<Record<string, PlanContextRule>> = LEGACY_PLAN_CONTEXT): ModelMessage[] {
	const lastUser = messages.map((message) => message.role).lastIndexOf("user");
	// The model names the tool: "constructor" must not find a rule.
	const ruleFor = (toolName: string) => (Object.hasOwn(rules, toolName) ? rules[toolName] : undefined);
	return messages.flatMap((message, index): ModelMessage[] => {
		if (index === lastUser) return [{ role: "user", content: "" }];
		if (message.role === "assistant" && Array.isArray(message.content)) {
			const content = message.content.flatMap((part): Exclude<typeof message.content, string> => {
				if (part.type === "tool-approval-request") return [{ type: "tool-approval-request", approvalId: part.approvalId, toolCallId: part.toolCallId }];
				const rule = part.type === "tool-call" ? ruleFor(part.toolName) : undefined;
				if (part.type !== "tool-call" || !rule || rule.calls === "none" || (rule.calls === "turn" && index < lastUser)) return [];
				return [{ type: "tool-call", toolCallId: part.toolCallId, toolName: part.toolName, input: rule.keepCallInput ? part.input : {} }];
			});
			return content.length ? [{ role: "assistant", content }] : [];
		}
		if (message.role === "tool") {
			const content = message.content.flatMap((part): typeof message.content => {
				if (part.type === "tool-approval-response") return [{ type: "tool-approval-response", approvalId: part.approvalId, approved: part.approved }];
				const rule = part.type === "tool-result" ? ruleFor(part.toolName) : undefined;
				if (part.type !== "tool-result" || !rule) return [];
				const output = keptOutput(part.output, rule);
				return output ? [{ type: "tool-result", toolCallId: part.toolCallId, toolName: part.toolName, output }] : [];
			});
			return content.length ? [{ role: "tool", content }] : [];
		}
		return [];
	});
}

function keptOutput(output: ToolResultPart["output"], { keepResultPaths = [], keepResultMarker }: PlanContextRule): ToolResultPart["output"] | undefined {
	const value =
		output.type === "json"
			? atPaths(
					output.value,
					keepResultPaths.map((path) => path.replaceAll("[]", ".[]").split(".").filter(Boolean)),
				)
			: undefined;
	if (value !== undefined) return { type: "json", value: value as never };
	return keepResultMarker ? { type: "text", value: "" } : undefined;
}

/** The parts of a JSON value at `paths`, in the shape it had, or undefined when it has none. "[]" stands for each item of a list. */
function atPaths(value: unknown, paths: string[][]): unknown {
	if (paths.some((path) => !path.length)) return value ?? undefined;
	const under = (key: string) => paths.flatMap(([first, ...rest]) => (first === key ? [rest] : []));
	if (Array.isArray(value)) {
		const items = value.map((item) => atPaths(item, under("[]"))).filter((item) => item !== undefined);
		return items.length ? items : undefined;
	}
	if (typeof value !== "object" || value === null) return undefined;
	const kept = [...new Set(paths.flatMap(([key]) => key ?? []))].flatMap((key) => {
		const found = Object.hasOwn(value, key) ? atPaths((value as Record<string, unknown>)[key], under(key)) : undefined;
		return found === undefined ? [] : [[key, found] as const];
	});
	return kept.length ? Object.fromEntries(kept) : undefined;
}
