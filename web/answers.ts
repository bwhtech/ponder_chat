import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from "ai";
import { ASK_USER_PART } from "../shared/ask-user";

/**
 * The person answered all that the last reply asked, so the chat sends their answers: its
 * approvals, and its questions (ask_user). Every call of the last step must be settled. The
 * AI SDK's own check for tool results would also send a reply that ends on a finished tool,
 * such as an answer from Sources, again and again.
 */
export function answeredByPerson(options: { messages: UIMessage[] }): boolean {
	if (lastAssistantMessageIsCompleteWithApprovalResponses(options)) return true;
	const last = options.messages.at(-1);
	if (last?.role !== "assistant") return false;
	const step = last.parts.slice(last.parts.map((part) => part.type).lastIndexOf("step-start") + 1).filter(isToolUIPart);
	return step.some((part) => part.type === ASK_USER_PART && part.state === "output-available") && step.every((part) => part.state.startsWith("output-"));
}
