import { defineAsyncComponent, ref } from "vue";
import { once } from "./once";
import { toastsWanted } from "./toasts";

type Parts = typeof import("./transcript");
/** The transcript's components; it also exports functions (for quotes), which are not. */
type PartName = { [K in keyof Parts]: Parts[K] extends (...args: never[]) => unknown ? never : K }[keyof Parts];

/** The transcript's chunk has loaded. Until then a chat that opens with messages shows the skeleton (ChatView.vue). */
export const transcriptReady = ref(false);

/**
 * The transcript's chunk (transcript.ts), loaded once: by the first chat with messages, or
 * ahead of time. Some of its components show frappe-ui's toasts themselves, so the toasts'
 * host mounts with it (toasts.ts).
 */
export const loadTranscript = once(() =>
	import("./transcript").then((parts) => {
		toastsWanted.value = true;
		transcriptReady.value = true;
		return parts;
	}),
);

/**
 * One of the transcript's components, which renders once its chunk is here. Typed as the
 * component itself, so templates check its props. Made once, here, not per chat: after the
 * first load, a chat that opens renders its messages at once.
 */
function part<K extends PartName>(name: K): Parts[K] {
	return defineAsyncComponent(() => loadTranscript().then((parts) => parts[name])) as unknown as Parts[K];
}

export const Conversation = part("Conversation");
export const ConversationContent = part("ConversationContent");
export const ConversationItem = part("ConversationItem");
export const ConversationScrollButton = part("ConversationScrollButton");
export const Loader = part("Loader");
export const Message = part("Message");
export const MessageAction = part("MessageAction");
export const MessageActions = part("MessageActions");
export const MessageContent = part("MessageContent");
export const MessageCopyAction = part("MessageCopyAction");
export const MessageEdit = part("MessageEdit");
export const MessageParts = part("MessageParts");
export const CitationChip = part("CitationChip");
export const CiteSelection = part("CiteSelection");
export const CompactionDivider = part("CompactionDivider");
export const NamedPages = part("NamedPages");
export const PromptRail = part("PromptRail");
export const ReplyFeedback = part("ReplyFeedback");
export const ReplySourcesButton = part("ReplySourcesButton");
export const SkillChip = part("SkillChip");
export const ToolContext = part("ToolContext");

