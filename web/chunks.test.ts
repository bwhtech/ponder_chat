import { describe, expect, it, vi } from "vitest";

/**
 * The chunk modules: each re-exports what one lazy import needs, so a page loads it only
 * when it is wanted. The libraries are stand-ins here; each chunk must hand on the same thing.
 */
const lib = vi.hoisted(() => {
	const part = (name: string) => ({ name });
	return {
		frappeUi: { Alert: part("Alert"), BottomSheet: part("BottomSheet"), Breadcrumbs: part("Breadcrumbs"), dialog: part("dialog"), Dialogs: part("Dialogs"), toast: part("toast") },
		elements: Object.fromEntries(
			["Response", "Conversation", "ConversationContent", "ConversationItem", "ConversationScrollButton", "Loader", "Message", "MessageActions", "MessageContent", "MessageCopyAction", "MessageParts"].map(
				(name) => [name, part(name)],
			),
		),
		vue: (name: string) => ({ default: part(name) }),
		useChat: part("useChat"),
		WorkflowChatTransport: part("WorkflowChatTransport"),
		lastAssistant: part("lastAssistantMessageIsCompleteWithApprovalResponses"),
		highlight: { markQuote: part("markQuote"), revealCitation: part("revealCitation") },
		text: { findSource: part("findSource"), resolveRange: part("resolveRange") },
	};
});

vi.mock("frappe-ui", () => lib.frappeUi);
vi.mock("frappe-ui-ai-elements", () => lib.elements);
vi.mock("@ai-sdk/vue", () => ({ useChat: lib.useChat }));
vi.mock("@ai-sdk/workflow/client", () => ({ WorkflowChatTransport: lib.WorkflowChatTransport }));
vi.mock("ai", () => ({ lastAssistantMessageIsCompleteWithApprovalResponses: lib.lastAssistant }));
vi.mock("./cite/highlight", () => lib.highlight);
vi.mock("./cite/text", () => lib.text);
vi.mock("./ToastsHost.vue", () => lib.vue("ToastsHost"));
vi.mock("./DialogPlaceholder.vue", () => lib.vue("DialogPlaceholder"));
vi.mock("./PageOpening.vue", () => lib.vue("PageOpening"));
vi.mock("./settings/SettingsPlaceholder.vue", () => lib.vue("SettingsPlaceholder"));
vi.mock("./side-panel/PanelPlaceholder.vue", () => lib.vue("PanelPlaceholder"));
vi.mock("./workspaces/WorkspaceDialogPlaceholder.vue", () => lib.vue("WorkspaceDialogPlaceholder"));
vi.mock("./cite/CitationChip.vue", () => lib.vue("CitationChip"));
vi.mock("./cite/CiteSelection.vue", () => lib.vue("CiteSelection"));
vi.mock("./CompactionDivider.vue", () => lib.vue("CompactionDivider"));
vi.mock("./ReplyFeedback.vue", () => lib.vue("ReplyFeedback"));
vi.mock("./skills/SkillChip.vue", () => lib.vue("SkillChip"));
vi.mock("./ToolContext.vue", () => lib.vue("ToolContext"));
vi.mock("./workspaces/NamedPages.vue", () => lib.vue("NamedPages"));

describe("chunks", () => {
	it("hand on frappe-ui's parts", async () => {
		expect((await import("./alert")).Alert).toBe(lib.frappeUi.Alert);
		expect((await import("./bottom-sheet")).BottomSheet).toBe(lib.frappeUi.BottomSheet);
		expect((await import("./breadcrumbs")).Breadcrumbs).toBe(lib.frappeUi.Breadcrumbs);
		const host = await import("./dialogs-host");
		expect(host.dialog).toBe(lib.frappeUi.dialog);
		expect(host.Dialogs).toBe(lib.frappeUi.Dialogs);
		const toasts = await import("./toasts-host");
		expect(toasts.toast).toBe(lib.frappeUi.toast);
		expect(toasts.ToastsHost).toEqual({ name: "ToastsHost" });
	});

	it("hand on the AI SDK's chat", async () => {
		const sdk = await import("./chat-sdk");
		expect(sdk.useChat).toBe(lib.useChat);
		expect(sdk.WorkflowChatTransport).toBe(lib.WorkflowChatTransport);
		expect(sdk.lastAssistantMessageIsCompleteWithApprovalResponses).toBe(lib.lastAssistant);
	});

	it("hand on the Markdown renderer", async () => {
		expect((await import("./markdown-response")).Response).toBe(lib.elements.Response);
	});

	it("hand on the stand-ins", async () => {
		const standIns = await import("./stand-ins");
		expect({ ...standIns }).toEqual({
			DialogPlaceholder: { name: "DialogPlaceholder" },
			PageOpening: { name: "PageOpening" },
			SettingsPlaceholder: { name: "SettingsPlaceholder" },
			PanelPlaceholder: { name: "PanelPlaceholder" },
			WorkspaceDialogPlaceholder: { name: "WorkspaceDialogPlaceholder" },
		});
	});

	it("hand on the transcript's components and quote helpers", async () => {
		const transcript = await import("./transcript");
		for (const name of ["Conversation", "ConversationContent", "ConversationItem", "ConversationScrollButton", "Loader", "Message", "MessageActions", "MessageContent", "MessageCopyAction", "MessageParts"] as const) {
			expect(transcript[name]).toBe(lib.elements[name]);
		}
		for (const name of ["CitationChip", "CiteSelection", "CompactionDivider", "NamedPages", "ReplyFeedback", "SkillChip", "ToolContext"] as const) {
			expect(transcript[name]).toEqual({ name });
		}
		expect(transcript.markQuote).toBe(lib.highlight.markQuote);
		expect(transcript.revealCitation).toBe(lib.highlight.revealCitation);
		expect(transcript.findSource).toBe(lib.text.findSource);
		expect(transcript.resolveRange).toBe(lib.text.resolveRange);
	});

	it("hand on hono's client, the real one", async () => {
		const { hc } = await import("./api-client");
		expect(typeof hc).toBe("function");
		expect(typeof hc("/")).toBe("function");
	});
});
