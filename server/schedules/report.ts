import { isToolUIPart, type UIMessage } from "ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import { SIGN_IN_AGAIN } from "../mcp/catalog.ts";
import { problem } from "../runtime/Database.ts";
import * as Threads from "../threads/Threads.ts";
import * as Schedules from "./Schedules.ts";

/**
 * How a schedule's started runs ended: the sweep's job after the start (run.ts). It reads
 * each run whose workflow run finished (Schedules.finishedRuns), outside the reply's own
 * workflow (chatTurn), from what the run left: its end in thread_runs, and its chat as the
 * reply saved it. Then it records the run (Schedules.settle):
 *
 * - failed: the workflow run failed or was stopped, or a connector needed a new sign-in;
 * - needs_approval: the reply waits for the person to approve a tool. Ponder never
 *   approves one for them; they approve it in the chat, and the run carries on there;
 * - done: anything else.
 *
 * Three failures in a row pause the schedule (Schedules.MAX_FAILURES). The emails about
 * the runs it settled go from notify.ts, which reads them from schedule_runs.
 */

/** Why Ponder paused a schedule after its failures in a row, as Settings shows it. */
export const PAUSED_FAILURES = `Its last ${Schedules.MAX_FAILURES} runs failed. Check the latest run, then resume it.`;
export const PAUSED_CONNECTOR = "A connector it uses needs you to sign in again. Reconnect it in Settings, Connectors, then resume it.";

/** A failed run's error, as Settings shows it. Never the prompt, the reply or a tool's output. */
export const RUN_ERRORS = {
	failed: "The run failed before it finished its answer.",
	cancelled: "The run was stopped before it finished.",
	lost: "The run ended without saving an answer.",
} as const;

const MAX_NAME = 60;

/** The connector's error: its name, as its tool's result gave it, cut short. */
export const connectorError = (name: string | null) => `${name ?? "A connector"} needs you to sign in again. Reconnect it in Settings, Connectors.`;

/** The tool parts of the run's replies. A schedule's chat has the one prompt, so every assistant message is the run's. */
const toolParts = (messages: ReadonlyArray<UIMessage>) => messages.filter((message) => message.role === "assistant").flatMap((message) => message.parts.filter(isToolUIPart));

/** The reply waits for the person to approve a tool: its last message has a call that asks. */
export function waitsForApproval(messages: ReadonlyArray<UIMessage>) {
	const last = messages.filter((message) => message.role === "assistant").at(-1);
	return Boolean(last?.parts.some((part) => isToolUIPart(part) && part.state === "approval-requested"));
}

/**
 * The connector whose sign-in ended during the run, by the result its tools gave
 * (mcp/catalog.ts, mcp/Connectors.ts: "<name> needs the person to sign in again…"). Its
 * name, or null when the result did not give one; none when no tool said so.
 */
export function signedOutConnector(messages: ReadonlyArray<UIMessage>): Option.Option<string | null> {
	for (const part of toolParts(messages)) {
		if (part.state !== "output-available") continue;
		const text = typeof part.output === "string" ? part.output : JSON.stringify(part.output ?? null);
		const at = text.indexOf(SIGN_IN_AGAIN);
		if (at === -1) continue;
		const name = /([^"\n]+) $/.exec(text.slice(Math.max(0, at - MAX_NAME - 1), at))?.[1]?.trim();
		return Option.some(name ? name.slice(0, MAX_NAME) : null);
	}
	return Option.none();
}

/** How the run ended, from its workflow run's end and its chat. */
export function outcomeOf(end: Schedules.FinishedRun["end"], messages: ReadonlyArray<UIMessage>): Schedules.Outcome {
	const failure = (error: string, reconnect = false): Schedules.Outcome => ({ status: "failed", error, reconnect, pauseReason: reconnect ? PAUSED_CONNECTOR : PAUSED_FAILURES });
	if (end !== "finished") return failure(RUN_ERRORS[end]);
	if (waitsForApproval(messages)) return { status: "needs_approval" };
	const connector = signedOutConnector(messages);
	if (Option.isSome(connector)) return failure(connectorError(connector.value), true);
	return { status: "done" };
}

/**
 * The sweep's job: settles each started run whose workflow run ended, and gives the runs it
 * settled. One that fails to settle is logged and read again at the next sweep; it does
 * not stop the others.
 */
export const reportFinishedSchedules: Effect.Effect<Schedules.Settled[], SqlError, Schedules.Schedules | Threads.Threads> = Effect.gen(function* () {
	const schedules = yield* Schedules.Schedules;
	const threads = yield* Threads.Threads;
	const settled: Schedules.Settled[] = [];
	for (const run of yield* schedules.finishedRuns) {
		yield* Effect.gen(function* () {
			const messages = run.end === "lost" ? [] : yield* threads.load(run.threadId);
			const done = yield* schedules.settle(run, outcomeOf(run.end, messages));
			if (Option.isSome(done)) settled.push(done.value);
		}).pipe(
			Effect.catchCause((cause) =>
				Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logError(`schedules: could not report run ${run.runId}:`, problem(Cause.squash(cause))),
			),
		);
	}
	return settled;
}).pipe(Effect.withSpan("Schedules.reportFinished"));
