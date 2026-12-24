import type { UIMessage } from "ai";
import { ASK_USER_PART } from "./ask-user.ts";

/**
 * Closing what a reply left open when the person sends a new message instead. The page
 * does it to its own copy before it sends (web/ChatView.vue), and the server does it to
 * the saved copy (server/workflow/thread-merge.ts), which can hold calls the page never saw.
 */

const INTERRUPTED = "Stopped before it finished: the person sent a new message. The reply was cut off.";
const NOT_ANSWERED = "The person sent a new message instead of answering.";

/**
 * Closes what the last reply left open, before a new message goes out: an approval
 * nobody answered becomes a denial, and questions nobody answered (ask_user) or a tool
 * call cut off by Stop or Steer become an error. Without this the model gets a tool call
 * with no result.
 */
export function closeOpenCalls(messages: UIMessage[]): UIMessage[] | null {
	const last = messages[messages.length - 1];
	if (last?.role !== "assistant") return null;
	let changed = false;
	const parts = last.parts.map((part) => {
		if (!("state" in part) || !("toolCallId" in part) || part.type === "tool-propose_plan") return part;
		if (part.state === "approval-requested") {
			changed = true;
			return { ...part, state: "output-denied", approval: { ...part.approval, approved: false, reason: NOT_ANSWERED } } as unknown as typeof part;
		}
		if (part.state === "input-streaming" || part.state === "input-available") {
			changed = true;
			return { ...part, state: "output-error", errorText: part.type === ASK_USER_PART && part.state === "input-available" ? NOT_ANSWERED : INTERRUPTED } as unknown as typeof part;
		}
		return part;
	});
	return changed ? [...messages.slice(0, -1), { ...last, parts }] : null;
}
