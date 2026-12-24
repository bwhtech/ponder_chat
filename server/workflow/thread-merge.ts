import { isToolUIPart, type UIMessage } from "ai";
import { ASK_USER_PART } from "../../shared/ask-user.ts";
import { closeOpenCalls } from "../../shared/open-calls.ts";

/**
 * The thread to save when the page sends a message: the saved thread, with what the page
 * adds. The page sends its whole copy of the thread, and that copy can be behind the saved
 * one: a second tab or device that sent in the meantime, a reply that saved after this page
 * last looked. Saving the page's copy as it is would delete what it does not show.
 *
 * So the saved messages are kept, and the page's copy decides only:
 *
 * - its new message, at the end;
 * - its answers to the calls that still wait in the saved thread (approvals, ask_user,
 *   propose_plan, and calls it closes because the person sent a new message instead);
 * - a Retry: its copy ends on a saved message of the person's, and the one reply after it
 *   goes (the run writes it again); an edit of that message is a Retry with its new text;
 * - the web choice of the person's last message, which "Search the web for this" changes
 *   before a Retry (web/web-tools.ts).
 *
 * Undefined when the page's copy is behind: the saved thread has a message the page does
 * not show, or a call in a reply that the page has not seen. The page then loads the saved
 * thread (THREAD_CHANGED), and nothing it sent is saved.
 *
 * `replyId` is the message of the thread's latest run. The page may show it before it is
 * saved, or the run may have saved nothing (stopped before it wrote): then it is left out.
 * Its saved copy can also hold more than the page saw, so calls the page has not seen in
 * it do not make the page's copy stale.
 */
export function mergeThread(saved: UIMessage[], sent: UIMessage[], replyId: string | undefined): UIMessage[] | undefined {
	const savedIds = new Set(saved.map((message) => message.id));
	const last = sent.at(-1);
	const added = last?.role === "user" && !savedIds.has(last.id) ? last : undefined;
	const body = added ? sent.slice(0, -1) : sent;

	const merged: UIMessage[] = [];
	let at = 0;
	for (const [index, message] of body.entries()) {
		const own = saved[at];
		if (own?.id === message.id) {
			const kept = keep(own, message, { reply: own.id === replyId, tail: !added && index === body.length - 1 });
			if (!kept) return undefined;
			merged.push(kept);
			at++;
			continue;
		}
		// A reply that was never saved: the latest run's, not saved yet or stopped before it wrote, or one that wrote nothing.
		if (message.role === "assistant" && !savedIds.has(message.id) && (message.id === replyId || !wroteAnything(message))) continue;
		return undefined;
	}

	const rest = saved.slice(at);
	// A Retry: the page's copy ends on the person's message, and the reply after it is written again.
	const retried = !added && body.at(-1)?.role === "user" && rest.length === 1 && rest[0]!.role === "assistant";
	if (rest.length && !retried) return undefined;

	if (!added) return merged;
	// The page closed what the last reply left open before it sent; the saved copy may hold calls it never saw.
	return [...(closeOpenCalls(merged) ?? merged), added];
}

/** Parts that say how a reply went, not what it said (reply.ts). */
const STATUS_PARTS = new Set(["step-start", "data-compaction"]);

function wroteAnything(message: UIMessage) {
	return message.parts.some((part) => !STATUS_PARTS.has(part.type));
}

/** States of a call that still waits: for its input, its result, or the person's answer. */
const OPEN = new Set(["input-streaming", "input-available", "approval-requested"]);

/**
 * The saved message, with the page's answers. Undefined when the page has not seen a call
 * in it (outside the latest reply, which may have written on after the page last looked).
 */
function keep(own: UIMessage, sent: UIMessage, { reply, tail }: { reply: boolean; tail: boolean }): UIMessage | undefined {
	// The person's message: only a Retry's may change, and only its text (an edit) and web choice (shared/web-mode.ts).
	if (own.role === "user") return tail ? { ...own, parts: [...own.parts.filter((part) => part.type !== "text"), ...sent.parts.filter((part) => part.type === "text")], metadata: sent.metadata } : own;
	const answers = new Map(sent.parts.flatMap((part) => (isToolUIPart(part) ? [[part.toolCallId, part] as const] : [])));
	const parts: UIMessage["parts"] = [];
	for (const part of own.parts) {
		if (!isToolUIPart(part)) {
			parts.push(part);
			continue;
		}
		const answer = answers.get(part.toolCallId);
		if (!answer && !reply) return undefined;
		const taken = answer && OPEN.has(part.state) && answer.type === part.type ? answer : part;
		// The questions stay as the model asked them: the page gives the answers only.
		parts.push(taken.type === ASK_USER_PART && part.state === "input-available" ? ({ ...taken, input: part.input } as typeof part) : taken);
	}
	return { ...own, parts };
}
