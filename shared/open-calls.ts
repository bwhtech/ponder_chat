import type { UIMessage } from "ai";
import { ASK_USER_PART } from "./ask-user.ts";

/**
 * Closing what a reply left open when the person sends a new message instead. The page
 * does it to its own copy before it sends (web/ChatView.vue), and the server does it to
 * the saved copy (server/workflow/thread-merge.ts), which can hold calls the page never saw.
 */

/**
 * What a call with no result yet waits for. "standard": to run, or for the person's approval.
 * "question": for the person's answer, once its input is whole. "ignore": for nothing the
 * person or a new message settles, so it stays open.
 */
export type OpenCall = "standard" | "question" | "ignore";

const openCallOf = (type: string): OpenCall => (type === ASK_USER_PART ? "question" : "standard");

const INTERRUPTED = "Stopped before it finished: the person sent a new message. The reply was cut off.";
const NOT_ANSWERED = "The person sent a new message instead of answering.";

/**
 * Closes what the last reply left open, before a new message goes out: an approval
 * nobody answered becomes a denial, and questions nobody answered (ask_user) or a tool
 * call cut off by Stop or Steer become an error. Without this the model gets a tool call
 * with no result. `kindOf` tells what a part of a type waits for; the page asks its registry
 * (web/tools/registry.ts).
 */
export function closeOpenCalls(messages: UIMessage[], kindOf: (type: string) => OpenCall = openCallOf): UIMessage[] | null {
	const last = messages[messages.length - 1];
	if (last?.role !== "assistant") return null;
	let changed = false;
	const parts = last.parts.map((part) => {
		if (!("state" in part) || !("toolCallId" in part)) return part;
		const kind = kindOf(part.type);
		if (kind === "ignore") return part;
		if (part.state === "approval-requested") {
			changed = true;
			return { ...part, state: "output-denied", approval: { ...part.approval, approved: false, reason: NOT_ANSWERED } } as unknown as typeof part;
		}
		if (part.state === "input-streaming" || part.state === "input-available") {
			changed = true;
			return { ...part, state: "output-error", errorText: kind === "question" && part.state === "input-available" ? NOT_ANSWERED : INTERRUPTED } as unknown as typeof part;
		}
		return part;
	});
	return changed ? [...messages.slice(0, -1), { ...last, parts }] : null;
}
