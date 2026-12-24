import { describe, expect, it, vi } from "vitest";

const parts = vi.hoisted(() => {
	const names = [
		"Conversation",
		"ConversationContent",
		"ConversationItem",
		"ConversationScrollButton",
		"Loader",
		"Message",
		"MessageAction",
		"MessageActions",
		"MessageContent",
		"MessageCopyAction",
		"MessageEdit",
		"MessageParts",
		"NamedPages",
		"CitationChip",
		"CiteSelection",
		"CompactionDivider",
		"ReplyFeedback",
		"ReplySourcesButton",
		"SkillChip",
		"ToolContext",
	];
	return Object.fromEntries(names.map((name) => [name, { name }]));
});
vi.mock("./transcript", () => parts);

const module = await import("./transcript-parts");
const { toastsWanted } = await import("./toasts");

type Async = { __asyncLoader: () => Promise<unknown> };
const loader = (component: unknown) => (component as Async).__asyncLoader;

describe("transcript-parts", () => {
	it("loads the transcript once, and wants the toasts' host with it", async () => {
		expect(module.transcriptReady.value).toBe(false);
		const loaded = await module.loadTranscript();
		expect(loaded).toBe(await module.loadTranscript());
		expect(module.transcriptReady.value).toBe(true);
		expect(toastsWanted.value).toBe(true);
	});

	it("makes each component from its part of the chunk", async () => {
		const components = {
			Conversation: module.Conversation,
			ConversationContent: module.ConversationContent,
			ConversationItem: module.ConversationItem,
			ConversationScrollButton: module.ConversationScrollButton,
			Loader: module.Loader,
			Message: module.Message,
			MessageActions: module.MessageActions,
			MessageContent: module.MessageContent,
			MessageCopyAction: module.MessageCopyAction,
			MessageEdit: module.MessageEdit,
			MessageParts: module.MessageParts,
			NamedPages: module.NamedPages,
			CitationChip: module.CitationChip,
			CiteSelection: module.CiteSelection,
			CompactionDivider: module.CompactionDivider,
			ReplyFeedback: module.ReplyFeedback,
			ReplySourcesButton: module.ReplySourcesButton,
			SkillChip: module.SkillChip,
			ToolContext: module.ToolContext,
		};
		for (const [name, component] of Object.entries(components)) {
			await expect(loader(component)()).resolves.toEqual({ name });
		}
	});
});
