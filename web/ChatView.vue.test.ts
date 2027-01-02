// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import type { ChatStatus, UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { Me } from "./account";
import type { Citation } from "./cite/citations";
import type { CiteAnchor, PendingCite } from "./cite/selection";
import { THREAD_CHANGED } from "../shared/replies";

type TransportOptions = {
	api: string;
	prepareSendMessagesRequest: (args: { id: string; messages: UIMessage[] }) => { headers: Record<string, string>; body: Record<string, unknown> };
	fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

type LazyOptions = {
	id: string;
	transport: { options: TransportOptions };
	onData?: (part: { type: string; data?: unknown }) => void;
	onFinish?: (event: { isAbort: boolean; isDisconnect: boolean; isError: boolean }) => void;
	onError?: (err: Error) => void;
};

type SaveRecord = { id: string; messageId: string; createdAt: string; undoneAt: string | null };
type SavedEntry = { save: SaveRecord; operations: { memoryId: string; op: "remember" | "update" | "forget"; text?: string; note?: string }[] };

const {
	uiStubs,
	aiStubs,
	transcriptStubs,
	transcriptMocks,
	transcriptReady,
	chatControl,
	accountMe,
	modelsState,
	threadMocks,
	notesState,
	feedbackState,
	workspaceState,
	skillPickerState,
	thinkingState,
	stopPostMock,
} = await vi.hoisted(async () => {
	const vue = await import("vue");

	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({ name, setup: (_, { slots, attrs }) => () => vue.h(tag, { ...attrs, "data-stub": name }, slots.default?.()) });

	const Button = vue.defineComponent({
		name: "Button",
		props: { variant: String, size: String, iconLeft: String },
		emits: ["click"],
		setup: (_, { slots, emit, attrs }) => () =>
			vue.h("button", { ...attrs, type: "button", onClick: (event: MouseEvent) => emit("click", event) }, slots.default?.()),
	});

	const Alert = vue.defineComponent({
		name: "Alert",
		props: { theme: String, title: String, description: String, primaryAction: Object as () => { label: string; onClick: () => void } },
		setup: (props, { attrs }) => () =>
			vue.h("div", { ...attrs, role: "alert" }, [
				vue.h("strong", props.title ?? ""),
				vue.h("p", props.description ?? ""),
				props.primaryAction ? vue.h("button", { type: "button", "data-alert-action": props.primaryAction.label, onClick: props.primaryAction.onClick }, props.primaryAction.label) : null,
			]),
	});

	const submitSpy = vi.fn();
	const PromptInput = vue.defineComponent({
		name: "PromptInput",
		props: { modelValue: { type: String, default: "" }, status: String, disabled: Boolean, accept: String, ready: Boolean, queue: Boolean },
		emits: ["update:modelValue", "submit", "stop"],
		setup(props, { slots, emit, expose }) {
			expose({ submit: submitSpy });
			return () =>
				vue.h("div", { "data-stub": "prompt-input", "data-disabled": String(Boolean(props.disabled)) }, [
					slots.default?.(),
					vue.h("button", {
						type: "button",
						"data-act": "type-text",
						onClick: () => emit("update:modelValue", "Typed message"),
					}),
					vue.h("button", {
						type: "button",
						"data-act": "submit-text",
						onClick: () => emit("submit", { text: props.modelValue, files: [] }),
					}),
					vue.h("button", {
						type: "button",
						"data-act": "submit-file",
						onClick: () => emit("submit", { text: props.modelValue, files: [new File(["hello"], "doc.txt", { type: "text/plain" })] }),
					}),
					vue.h("button", {
						type: "button",
						"data-act": "stop",
						onClick: () => emit("stop"),
					}),
				]);
		},
	});

	const PromptInputTextarea = vue.defineComponent({
		name: "PromptInputTextarea",
		props: { placeholder: String },
		setup: (props) => () => vue.h("textarea", { placeholder: props.placeholder }),
	});

	const Suggestion = vue.defineComponent({
		name: "Suggestion",
		props: { suggestion: { type: String, required: true } },
		emits: ["select"],
		setup: (props, { emit }) => () =>
			vue.h("button", { type: "button", "data-suggestion": props.suggestion, onClick: () => emit("select", props.suggestion) }, props.suggestion),
	});

	const CitationChip = vue.defineComponent({
		name: "CitationChip",
		props: {
			citation: { type: Object as () => Citation, required: true },
			composer: Boolean,
			editing: Boolean,
			anchor: { type: Object as () => CiteAnchor | null, default: null },
		},
		emits: ["reveal", "edit", "remove", "save", "send", "cancel"],
		setup: (props, { emit }) => () =>
			vue.h(
				"div",
				{
					"data-stub": props.composer ? "composer-cite-chip" : "message-cite-chip",
					"data-editing": String(Boolean(props.editing)),
					"data-has-anchor": String(Boolean(props.anchor)),
				},
				[
					vue.h("button", { type: "button", "data-cite-act": "reveal", onClick: () => emit("reveal") }, "reveal"),
					vue.h("button", { type: "button", "data-cite-act": "edit", onClick: () => emit("edit") }, "edit"),
					vue.h("button", { type: "button", "data-cite-act": "remove", onClick: () => emit("remove") }, "remove"),
					vue.h("button", { type: "button", "data-cite-act": "save", onClick: () => emit("save", "my note") }, "save"),
					vue.h("button", { type: "button", "data-cite-act": "send", onClick: () => emit("send", "send note") }, "send"),
					vue.h("button", { type: "button", "data-cite-act": "cancel", onClick: () => emit("cancel") }, "cancel"),
					vue.h(
						"button",
						{
							type: "button",
							"data-cite-act": "read-anchor",
							onClick: () => props.anchor?.getBoundingClientRect(),
						},
						"anchor",
					),
				],
			),
	});

	const CiteSelection = vue.defineComponent({
		name: "CiteSelection",
		props: { area: Object as () => HTMLElement | null },
		emits: ["cite"],
		setup: (_, { emit }) => () =>
			vue.h("div", { "data-stub": "cite-selection" }, [
				vue.h("button", {
					type: "button",
					"data-cite-trigger": "in-view",
					onClick: () => {
						const span = document.createElement("span");
						const range = {
							startContainer: { parentElement: span },
							getBoundingClientRect: () => ({ top: 20, bottom: 40, left: 0, right: 100, width: 100, height: 20, x: 0, y: 20, toJSON: () => ({}) }),
							getClientRects: () => ({ length: 1, item: () => ({ top: 20, bottom: 40, left: 0, right: 100, width: 100, height: 20 }) }),
						} as unknown as Range;
						const pending: PendingCite = {
							citation: { messageId: "a1", text: "quoted text", start: 0, end: 11, prefix: "", suffix: "" },
							range,
							x: 0,
							y: 0,
							tooLong: false,
						};
						emit("cite", pending);
					},
				}),
				vue.h("button", {
					type: "button",
					"data-cite-trigger": "empty-rects",
					onClick: () => {
						const range = {
							startContainer: { parentElement: null },
							getBoundingClientRect: () => ({ top: 20, bottom: 40, left: 0, right: 100, width: 100, height: 20, x: 0, y: 20, toJSON: () => ({}) }),
							getClientRects: () => ({ length: 0, item: () => null }),
						} as unknown as Range;
						const pending: PendingCite = {
							citation: { messageId: "a1", text: "second quote", start: 12, end: 24, prefix: "", suffix: "" },
							range,
							x: 0,
							y: 0,
							tooLong: false,
						};
						emit("cite", pending);
					},
				}),
			]),
	});

	const SkillChip = vue.defineComponent({
		name: "SkillChip",
		props: { name: String, removable: Boolean },
		emits: ["remove"],
		setup: (props, { emit }) => () =>
			vue.h("span", { "data-stub": "skill-chip", "data-skill": props.name }, [
				props.name ?? "",
				props.removable ? vue.h("button", { type: "button", "data-skill-remove": props.name, onClick: () => emit("remove") }, "x") : null,
			]),
	});

	const SkillMenu = vue.defineComponent({
		name: "SkillMenu",
		props: { items: Array, query: String, active: Number },
		emits: ["choose", "hover"],
		setup: (props, { emit }) => () =>
			vue.h("div", { "data-stub": "skill-menu", "data-active": String(props.active) }, [
				vue.h("button", { type: "button", "data-skill-hover": "1", onClick: () => emit("hover", 1) }),
				vue.h("button", { type: "button", "data-skill-choose": "0", onClick: () => emit("choose", { name: "writer" }) }),
			]),
	});

	const MessageParts = vue.defineComponent({
		name: "MessageParts",
		props: { message: Object as () => UIMessage, streaming: Boolean },
		emits: ["approve", "deny"],
		setup: (props, { emit }) => () =>
			vue.h("div", { "data-stub": "message-parts", "data-msg": props.message?.id }, [
				vue.h("button", { type: "button", "data-part-act": "approve", onClick: () => emit("approve", "ap-1") }),
				vue.h("button", { type: "button", "data-part-act": "deny", onClick: () => emit("deny", "ap-2") }),
			]),
	});

	const ReplyFeedback = vue.defineComponent({
		name: "ReplyFeedback",
		props: { rating: String },
		emits: ["vote"],
		setup: (_, { emit }) => () =>
			vue.h("button", { type: "button", "data-stub": "reply-feedback", onClick: () => emit("vote", "up") }),
	});

	// A button per person's message that asks the chat to render it, and shows the answer.
	const PromptRail = vue.defineComponent({
		name: "PromptRail",
		props: {
			messages: { type: Array as unknown as import("vue").PropType<{ id: string; role: string }[]>, required: true },
			reveal: { type: Function as unknown as import("vue").PropType<(id: string) => boolean>, required: true },
		},
		setup(props) {
			const answers = vue.ref<Record<string, string>>({});
			return () =>
				vue.h(
					"div",
					{ "data-stub": "PromptRail" },
					props.messages
						.filter((message) => message.role === "user")
						.map((message) =>
							vue.h(
								"button",
								{
									type: "button",
									"data-rail-reveal": message.id,
									"data-revealed": answers.value[message.id],
									onClick: () => (answers.value = { ...answers.value, [message.id]: String(props.reveal(message.id)) }),
								},
								message.id,
							),
						),
				);
		},
	});

	const Loader = vue.defineComponent({
		name: "Loader",
		props: { text: String },
		setup: (props, { attrs }) => () => vue.h("div", { ...attrs, "data-stub": "loader" }, props.text ?? ""),
	});

	const chatMessages = vue.ref<UIMessage[]>([]);
	const chatStatus = vue.ref<ChatStatus>("ready");
	const chatError = vue.ref<Error | undefined>(undefined);
	let lastLazyOptions: LazyOptions | undefined;

	const chatControl = {
		messages: chatMessages,
		status: chatStatus,
		error: chatError,
		sendMessage: vi.fn(() => Promise.resolve()),
		addToolApprovalResponse: vi.fn(() => Promise.resolve()),
		stop: vi.fn(() => Promise.resolve()),
		regenerate: vi.fn(() => Promise.resolve()),
		resumeStream: vi.fn(() => Promise.resolve()),
		submitSpy,
		getLastOptions: () => lastLazyOptions,
		setLastOptions: (opts: LazyOptions) => {
			lastLazyOptions = opts;
		},
	};

	const unmarkMock = vi.fn();
	const findSourceMock = vi.fn<(id: string) => HTMLElement | null>(() => null);
	const markQuoteMock = vi.fn<(range: Range) => () => void>(() => unmarkMock);
	const resolveRangeMock = vi.fn<(source: HTMLElement, citation: Citation) => Range | null>(() => null);
	const revealCitationMock = vi.fn<(citation: Citation, expand: () => boolean) => Promise<void>>(async (_citation, expand) => {
		expand();
	});

	const transcriptReady = vue.ref(true);

	const notesByMessage = vue.ref(new Map<string, SavedEntry[]>());
	const notesFresh = vue.ref(new Set<string>());
	const notesState = {
		byMessage: notesByMessage,
		fresh: notesFresh,
		load: vi.fn(() => Promise.resolve()),
		undo: vi.fn(() => Promise.resolve()),
	};

	const feedbackState = {
		byMessage: vue.ref(new Map<string, "up" | "down">()),
		load: vi.fn(() => Promise.resolve()),
		toggle: vi.fn(() => Promise.resolve()),
	};

	const workspaceState = {
		firstMessage: undefined as
			| {
					text: string;
					files: File[];
					skills: string[];
					model?: string;
					web: { web: boolean; research: boolean };
					from?: { left: number; bottom: number };
			  }
			| undefined,
		chosen: vue.ref<string | null>(null),
		locked: vue.ref(false),
		summary: vue.ref<{ id: string; slug: string; name: string } | undefined>(undefined),
		pickable: vue.ref(false),
		lostAccess: vue.ref(false),
		recheck: vi.fn(),
	};

	const skillPickerState = {
		chosen: vue.ref<string[]>([]),
		typed: vue.ref<{ query: string } | null>(null),
		matches: vue.ref<{ name: string; title: string }[]>([]),
		open: vue.ref(false),
		active: vue.ref(0),
		choose: vi.fn(),
		remove: vi.fn((name: string) => {
			skillPickerState.chosen.value = skillPickerState.chosen.value.filter((s) => s !== name);
		}),
		take: vi.fn(() => {
			const taken = [...skillPickerState.chosen.value];
			skillPickerState.chosen.value = [];
			return taken;
		}),
		listeners: {},
	};

	const thinkingState = {
		thinking: vue.ref(false),
		text: vue.ref("Thinking"),
	};

	const stopPostMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));

	return {
		uiStubs: { Button },
		aiStubs: {
			ConversationEmptyState: slotted("ConversationEmptyState"),
			PromptInput,
			PromptInputAttachButton: slotted("PromptInputAttachButton", "button"),
			PromptInputFooter: slotted("PromptInputFooter"),
			PromptInputHeader: slotted("PromptInputHeader"),
			PromptInputQueue: vue.defineComponent({
				name: "PromptInputQueue",
				props: { editing: String, items: Array },
				emits: ["update:editing", "steer", "remove", "update", "reorder"],
				setup: (_, { emit }) => () =>
					vue.h("button", { type: "button", "data-stub": "prompt-input-queue", onClick: () => emit("update:editing", "q1") }),
			}),
			PromptInputSubmit: slotted("PromptInputSubmit", "button"),
			PromptInputTextarea,
			PromptInputTools: slotted("PromptInputTools"),
			Suggestion,
			Suggestions: slotted("Suggestions"),
		},
		transcriptStubs: {
			Alert,
			OutOfCredits: slotted("OutOfCredits"),
			CitationChip,
			CiteSelection,
			CompactionDivider: slotted("CompactionDivider"),
			Conversation: slotted("Conversation"),
			ConversationContent: slotted("ConversationContent"),
			ConversationItem: slotted("ConversationItem"),
			ConversationScrollButton: slotted("ConversationScrollButton"),
			PromptRail,
			Loader,
			Message: slotted("Message"),
			MessageAction: slotted("MessageAction"),
			MessageActions: slotted("MessageActions"),
			MessageContent: slotted("MessageContent"),
			MessageCopyAction: slotted("MessageCopyAction"),
			MessageEdit: slotted("MessageEdit"),
			MessageParts,
			NamedPages: slotted("NamedPages"),
			ReplyFeedback,
			SkillChip,
			SkillMenu,
			ToolContext: slotted("ToolContext"),
			ModelSelector: vue.defineComponent({
				name: "ModelSelector",
				props: { modelValue: String, models: Array },
				emits: ["update:modelValue"],
				setup: (_, { emit }) => () =>
					vue.h("button", { type: "button", "data-stub": "model-selector", onClick: () => emit("update:modelValue", "claude-sonnet") }),
			}),
			WebTools: vue.defineComponent({
				name: "WebTools",
				props: { web: Boolean, research: Boolean, inWorkspace: Boolean, disabled: Boolean },
				emits: ["update:web", "update:research"],
				setup: (_, { emit }) => () =>
					vue.h("div", { "data-stub": "web-tools" }, [
						vue.h("button", { type: "button", "data-wt": "web", onClick: () => emit("update:web", true) }),
						vue.h("button", { type: "button", "data-wt": "research", onClick: () => emit("update:research", true) }),
					]),
			}),
			WorkspacePicker: vue.defineComponent({
				name: "WorkspacePicker",
				props: { modelValue: String },
				emits: ["update:modelValue"],
				setup: (_, { emit }) => () =>
					vue.h("button", { type: "button", "data-stub": "workspace-picker", onClick: () => emit("update:modelValue", "ws-1") }),
			}),
		},
		transcriptMocks: {
			unmarkMock,
			findSourceMock,
			markQuoteMock,
			resolveRangeMock,
			revealCitationMock,
		},
		transcriptReady,
		chatControl,
		accountMe: vue.ref<Me | null | undefined>(null),
		modelsState: {
			acceptedFiles: vue.ref("*/*"),
			defaultModel: vue.ref("auto"),
			features: vue.ref({ python: true }),
			overUploadLimit: async () => false,
			models: vue.ref([
				{ id: "auto", name: "Auto" },
				{ id: "claude-sonnet", name: "Claude Sonnet" },
			]),
			modelName: (id: string) => (id === "claude-sonnet" ? "Claude Sonnet" : undefined),
		},
		threadMocks: {
			chatBusy: vue.ref(false),
			remember: vi.fn(),
			added: vi.fn(),
			reload: vi.fn(() => Promise.resolve()),
		},
		notesState,
		feedbackState,
		workspaceState,
		skillPickerState,
		thinkingState,
		stopPostMock,
	};
});

vi.mock("frappe-ui", () => uiStubs);
vi.mock("frappe-ui-ai-elements", () => aiStubs);
vi.mock("./lazy-alert", () => ({ Alert: transcriptStubs.Alert, OutOfCredits: transcriptStubs.OutOfCredits }));
vi.mock("./account", () => ({ me: accountMe }));
vi.mock("./api", () => ({
	client: {
		api: {
			chat: {
				":id": {
					stop: {
						$post: stopPostMock,
					},
				},
			},
		},
	},
}));
vi.mock("./models", () => ({
	...modelsState,
	ModelSelector: transcriptStubs.ModelSelector,
}));
vi.mock("./threads", () => ({ useThreads: () => threadMocks }));
vi.mock("./remembered-notes", () => ({
	MEMORY_LABELS: { remember: "Remembered", update: "Updated", forget: "Forgot" },
	canUndo: (save: SaveRecord) => !save.undoneAt,
	useRememberedNotes: () => notesState,
}));
vi.mock("./reply-feedback", () => ({ useReplyFeedback: () => feedbackState }));
vi.mock("./reply-suggestions", async () => {
	const { ref } = await import("vue");
	return { useReplySuggestions: () => ({ shown: ref(null), load: vi.fn(), ask: vi.fn(), clear: vi.fn() }) };
});
vi.mock("./workspaces/chat-workspace", () => ({
	useChatWorkspace: (_threadId: string, saved: () => string | undefined, started: () => boolean) => {
		queueMicrotask(() => {
			saved();
			started();
		});
		return workspaceState;
	},
	WorkspacePicker: transcriptStubs.WorkspacePicker,
}));
vi.mock("./skills/picker", () => ({
	SkillMenu: transcriptStubs.SkillMenu,
	useSkillPicker: () => skillPickerState,
}));
vi.mock("./skills/skills", async () => {
	const actual = await vi.importActual<typeof import("./skills/skills")>("./skills/skills");
	return {
		...actual,
		loadSkills: vi.fn(() => Promise.resolve()),
	};
});
vi.mock("./preload", () => ({ preloadChat: vi.fn(() => Promise.resolve()) }));
vi.mock("./WebTools.vue", () => ({ __esModule: true, default: transcriptStubs.WebTools }));
vi.mock("./thinking", () => ({ useThinking: () => thinkingState }));
vi.mock("./attention", () => ({ useAttention: vi.fn() }));
vi.mock("./lazy-chat", () => ({
	useLazyChat: (
		factory: (sdk: {
			WorkflowChatTransport: new (options: TransportOptions) => { options: TransportOptions };
			lastAssistantMessageIsCompleteWithApprovalResponses: () => boolean;
		}) => LazyOptions,
		initialMessages: UIMessage[],
	) => {
		class FakeTransport {
			options: TransportOptions;
			constructor(options: TransportOptions) {
				this.options = options;
			}
		}
		chatControl.messages.value = [...initialMessages];
		chatControl.setLastOptions(
			factory({
				WorkflowChatTransport: FakeTransport,
				lastAssistantMessageIsCompleteWithApprovalResponses: () => false,
			}),
		);
		return {
			messages: chatControl.messages,
			status: chatControl.status,
			error: chatControl.error,
			sendMessage: chatControl.sendMessage,
			addToolApprovalResponse: chatControl.addToolApprovalResponse,
			stop: chatControl.stop,
			regenerate: chatControl.regenerate,
			resumeStream: chatControl.resumeStream,
		};
	},
}));
vi.mock("./transcript-parts", () => ({
	CitationChip: transcriptStubs.CitationChip,
	CiteSelection: transcriptStubs.CiteSelection,
	CompactionDivider: transcriptStubs.CompactionDivider,
	Conversation: transcriptStubs.Conversation,
	ConversationContent: transcriptStubs.ConversationContent,
	ConversationItem: transcriptStubs.ConversationItem,
	ConversationScrollButton: transcriptStubs.ConversationScrollButton,
	PromptRail: transcriptStubs.PromptRail,
	Loader: transcriptStubs.Loader,
	Message: transcriptStubs.Message,
	MessageAction: transcriptStubs.MessageAction,
	MessageActions: transcriptStubs.MessageActions,
	MessageContent: transcriptStubs.MessageContent,
	MessageCopyAction: transcriptStubs.MessageCopyAction,
	MessageEdit: transcriptStubs.MessageEdit,
	MessageParts: transcriptStubs.MessageParts,
	NamedPages: transcriptStubs.NamedPages,
	ReplyFeedback: transcriptStubs.ReplyFeedback,
	ReplySourcesButton: { render: () => null },
	SkillChip: transcriptStubs.SkillChip,
	ToolContext: transcriptStubs.ToolContext,
	transcriptReady,
	loadTranscript: vi.fn(() =>
		Promise.resolve({
			findSource: transcriptMocks.findSourceMock,
			markQuote: transcriptMocks.markQuoteMock,
			resolveRange: transcriptMocks.resolveRangeMock,
			revealCitation: transcriptMocks.revealCitationMock,
		}),
	),
}));

import ChatView from "./ChatView.vue";
import { citationPart } from "./cite/citations";
import { skillPart } from "./skills/skills";

function userMsg(id: string, text: string, metadata?: Record<string, unknown>): UIMessage {
	return { id, role: "user", parts: [{ type: "text", text }], metadata };
}

function assistantMsg(id: string, parts: UIMessage["parts"], metadata?: Record<string, unknown>): UIMessage {
	return { id, role: "assistant", parts, metadata };
}

describe("ChatView", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.stubGlobal("matchMedia", () => ({ matches: false }));
		accountMe.value = {
			user: { id: "u1", email: "a@example.com", name: "Alice", role: "user", adminScope: null },
			credits: { used: 0, limit: 100, remaining: 100, extra: 0, resetsAt: new Date().toISOString(), request: null },
			dashboards: { enabled: false, embedOrigin: null },
			mcp: { enabled: false, toolsets: [], toolCount: 0 },
		};
		transcriptReady.value = true;
		chatControl.messages.value = [];
		chatControl.status.value = "ready";
		chatControl.error.value = undefined;
		chatControl.sendMessage.mockReset().mockResolvedValue(undefined);
		chatControl.addToolApprovalResponse.mockReset().mockResolvedValue(undefined);
		chatControl.stop.mockReset().mockResolvedValue(undefined);
		chatControl.regenerate.mockReset().mockResolvedValue(undefined);
		chatControl.resumeStream.mockReset().mockResolvedValue(undefined);
		chatControl.submitSpy.mockReset();

		threadMocks.chatBusy.value = false;
		threadMocks.remember.mockReset();
		threadMocks.added.mockReset();
		threadMocks.reload.mockReset().mockResolvedValue(undefined);

		notesState.byMessage.value = new Map();
		notesState.fresh.value = new Set();
		notesState.load.mockReset().mockResolvedValue(undefined);
		notesState.undo.mockReset().mockResolvedValue(undefined);

		feedbackState.byMessage.value = new Map();
		feedbackState.load.mockReset().mockResolvedValue(undefined);
		feedbackState.toggle.mockReset().mockResolvedValue(undefined);

		workspaceState.firstMessage = undefined;
		workspaceState.chosen.value = null;
		workspaceState.summary.value = undefined;
		workspaceState.pickable.value = false;
		workspaceState.lostAccess.value = false;
		workspaceState.recheck.mockReset();

		skillPickerState.chosen.value = [];
		skillPickerState.typed.value = null;
		skillPickerState.matches.value = [];
		skillPickerState.open.value = false;
		skillPickerState.active.value = 0;
		skillPickerState.choose.mockReset();
		skillPickerState.remove.mockClear();
		skillPickerState.take.mockClear();

		thinkingState.thinking.value = false;
		thinkingState.text.value = "Thinking";

		transcriptMocks.unmarkMock.mockReset();
		transcriptMocks.findSourceMock.mockReset().mockReturnValue(null);
		transcriptMocks.markQuoteMock.mockReset().mockReturnValue(transcriptMocks.unmarkMock);
		transcriptMocks.resolveRangeMock.mockReset().mockReturnValue(null);
		transcriptMocks.revealCitationMock.mockReset().mockImplementation(async (_citation, expand) => {
			expand();
		});
		stopPostMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	it("handles pagination (showEarlier), full citation lifecycle (cite, edit, save, send, cancel, remove, revealQuote), and memory undo", async () => {
		// Build 15 messages (odd offset so turnStart walks back to user message) so PAGE=12 triggers "Show earlier messages".
		const initial: UIMessage[] = [];
		for (let i = 0; i < 6; i++) {
			initial.push(userMsg(`u${i}`, `Question ${i}`));
			initial.push(assistantMsg(`a${i}`, [{ type: "text", text: `Answer ${i}` }], { model: "claude-sonnet" }));
		}
		initial.push(userMsg("u-extra", "Extra"));
		initial.push({
			id: "u-cited",
			role: "user",
			parts: [skillPart("writer"), citationPart({ messageId: "a1", text: "old quote", start: 0, end: 9, prefix: "", suffix: "" }), { type: "text", text: "Follow up" }],
		});
		initial.push(
			assistantMsg("a-last", [
				{ type: "text", text: "Final answer" },
				{ type: "tool-offer_web_search", toolCallId: "ows-1", state: "output-available", input: { missing: "stats" }, output: {} } as UIMessage["parts"][number],
			]),
		);

		const saveActive: SaveRecord = { id: "s1", messageId: "a-last", createdAt: new Date().toISOString(), undoneAt: null };
		const saveUndone: SaveRecord = { id: "s2", messageId: "a-last", createdAt: new Date().toISOString(), undoneAt: new Date().toISOString() };
		notesState.byMessage.value = new Map([
			[
				"a-last",
				[
					{ save: saveActive, operations: [{ memoryId: "m1", op: "remember", text: "Likes tea" }] },
					{ save: saveUndone, operations: [{ memoryId: "m2", op: "forget", note: "Old note" }] },
				],
			],
		]);

		const wrapper = mount(ChatView, {
			props: { threadId: "t-cite", initialMessages: initial, running: true },
			attachTo: document.body,
		});
		await flushPromises();
		await nextTick();

		// Mock area bounding rect so isInside() returns true for y in [20, 40].
		const areaEl = wrapper.get<HTMLElement>(".relative.min-h-0.flex-1").element;
		areaEl.getBoundingClientRect = () =>
			({ top: 0, bottom: 500, left: 0, right: 800, width: 800, height: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

		expect(chatControl.resumeStream).toHaveBeenCalledTimes(1);
		expect(notesState.load).toHaveBeenCalledTimes(1);
		expect(feedbackState.load).toHaveBeenCalledTimes(1);

		// Message CitationChip reveal triggers revealQuote -> calls showEarlier when firstShown > 0, then returns false when 0.
		await wrapper.get("[data-stub='message-cite-chip'] [data-cite-act='reveal']").trigger("click");
		await flushPromises();
		expect(transcriptMocks.revealCitationMock).toHaveBeenCalledTimes(1);
		// Trigger reveal again now that firstShown === 0.
		await wrapper.get("[data-stub='message-cite-chip'] [data-cite-act='reveal']").trigger("click");
		await flushPromises();
		expect(transcriptMocks.revealCitationMock).toHaveBeenCalledTimes(2);

		// Cite #1 (in view) -> opens comment editor with anchor, marks quote.
		await wrapper.get("[data-cite-trigger='in-view']").trigger("click");
		await flushPromises();
		await nextTick();
		expect(transcriptMocks.markQuoteMock).toHaveBeenCalledTimes(1);
		const chip0 = () => wrapper.findAll("[data-stub='composer-cite-chip']")[0]!;
		expect(chip0().attributes("data-editing")).toBe("true");
		expect(chip0().attributes("data-has-anchor")).toBe("true");
		// Read anchor bounding rect (uses getClientRects).
		await chip0().get("[data-cite-act='read-anchor']").trigger("click");

		// Cancelling a NEW cite removes it.
		await chip0().get("[data-cite-act='cancel']").trigger("click");
		await nextTick();
		expect(wrapper.findAll("[data-stub='composer-cite-chip']")).toHaveLength(0);
		expect(transcriptMocks.unmarkMock).toHaveBeenCalled();

		// Add cite #1 again and SAVE its comment.
		await wrapper.get("[data-cite-trigger='in-view']").trigger("click");
		await flushPromises();
		await chip0().get("[data-cite-act='save']").trigger("click");
		await nextTick();
		expect(wrapper.findAll("[data-stub='composer-cite-chip']")).toHaveLength(1);
		expect(chip0().attributes("data-editing")).toBe("false");

		// Add cite #2 (empty getClientRects fallback) and read its anchor rect.
		await wrapper.get("[data-cite-trigger='empty-rects']").trigger("click");
		await flushPromises();
		await nextTick();
		const chip1 = () => wrapper.findAll("[data-stub='composer-cite-chip']")[1]!;
		await chip1().get("[data-cite-act='read-anchor']").trigger("click");
		// While editing index 1, removing index 0 decrements editingCite to 0!
		await chip0().get("[data-cite-act='remove']").trigger("click");
		await nextTick();
		expect(wrapper.findAll("[data-stub='composer-cite-chip']")).toHaveLength(1);
		expect(chip0().attributes("data-editing")).toBe("true");

		// Save cite so it's no longer new, then re-open via @edit (uses findSource + resolveRange) and cancel (keeps chip).
		await chip0().get("[data-cite-act='save']").trigger("click");
		await nextTick();
		const sourceEl = document.createElement("div");
		transcriptMocks.findSourceMock.mockReturnValueOnce(sourceEl);
		transcriptMocks.resolveRangeMock.mockReturnValueOnce(null);
		await chip0().get("[data-cite-act='edit']").trigger("click");
		await flushPromises();
		expect(transcriptMocks.findSourceMock).toHaveBeenCalledWith("a1");
		expect(transcriptMocks.resolveRangeMock).toHaveBeenCalled();
		// Cancel on existing edit closes editor without removing chip.
		await chip0().get("[data-cite-act='cancel']").trigger("click");
		await nextTick();
		expect(wrapper.findAll("[data-stub='composer-cite-chip']")).toHaveLength(1);

		// Composer chip @reveal and @send (saves comment + submits promptInput).
		await chip0().get("[data-cite-act='reveal']").trigger("click");
		await flushPromises();
		await chip0().get("[data-cite-act='send']").trigger("click");
		expect(chatControl.submitSpy).toHaveBeenCalledTimes(1);

		// Submit message with both skill chip and citation chip (while editor is open -> closes comment first) -> sendNow builds parts array.
		await chip0().get("[data-cite-act='edit']").trigger("click");
		await flushPromises();
		skillPickerState.chosen.value = ["writer"];
		await nextTick();
		await wrapper.get("[data-act='type-text']").trigger("click");
		await wrapper.get("[data-act='submit-text']").trigger("click");
		await flushPromises();
		const sentCalls = chatControl.sendMessage.mock.calls as unknown[][];
		const lastSent = sentCalls.at(-1)?.[0] as { parts?: { type: string; text?: string }[] } | undefined;
		expect(lastSent?.parts?.map((part) => part.type)).toEqual(["data-skill", "data-citation", "text"]);
		expect(lastSent?.parts?.at(-1)?.text).toBe("Typed message");

		// Offer web search button -> searchWebOnce calls regenerate().
		await wrapper.get("[data-slot='offer-web-search'] button").trigger("click");
		expect(chatControl.regenerate).toHaveBeenCalledTimes(1);

		// Memory undo & openMemory & Undone text.
		expect(wrapper.text()).toContain("Undone");
		await wrapper.get("[data-slot='memory-undo']").trigger("click");
		expect(notesState.undo).toHaveBeenCalledWith(saveActive);
		await wrapper.get("[data-slot='memory-note']").trigger("click");
		expect(wrapper.emitted("openMemory")).toHaveLength(1);

		// MessageParts approve/deny + ReplyFeedback vote.
		await wrapper.get("[data-part-act='approve']").trigger("click");
		await wrapper.get("[data-part-act='deny']").trigger("click");
		expect(chatControl.addToolApprovalResponse).toHaveBeenCalledWith({ id: "ap-1", approved: true, reason: undefined });
		expect(chatControl.addToolApprovalResponse).toHaveBeenCalledWith({ id: "ap-2", approved: false, reason: "The person denied this." });
		await wrapper.get("[data-stub='reply-feedback']").trigger("click");
		expect(feedbackState.toggle).toHaveBeenCalled();

		wrapper.unmount();
	});

	it("handles upload refusal/error/success, out-of-credits giveBack, SkillMenu, SkillChip remove, stopRun, THREAD_CHANGED, and busy unmount", async () => {
		const fetchMock = vi.fn<typeof fetch>();
		vi.stubGlobal("fetch", fetchMock);

		workspaceState.pickable.value = true;
		const wrapper = mount(ChatView, {
			props: {
				threadId: "t-send",
				initialMessages: [
					userMsg("u-res", "Research this", { web: "research" }),
					assistantMsg(
						"a-res",
						[
							{ type: "text", text: "Deep result" },
							{ type: "tool-mcp_call", toolCallId: "c-open", state: "approval-requested", input: {}, approval: { id: "ap-open" } } as UIMessage["parts"][number],
						],
						{ model: "retired-model" },
					),
				],
			},
			attachTo: document.body,
		});
		await flushPromises();
		await nextTick();

		// Exercise composer controls (WebTools, WorkspacePicker, ModelSelector).
		await wrapper.get("[data-wt='web']").trigger("click");
		await wrapper.get("[data-wt='research']").trigger("click");
		await wrapper.get("[data-stub='workspace-picker']").trigger("click");
		await wrapper.get("[data-stub='model-selector']").trigger("click");

		// SkillMenu hover/choose + SkillChip remove.
		skillPickerState.open.value = true;
		skillPickerState.typed.value = { query: "wr" };
		skillPickerState.chosen.value = ["writer"];
		await nextTick();
		await wrapper.get("[data-skill-hover='1']").trigger("click");
		expect(skillPickerState.active.value).toBe(1);
		await wrapper.get("[data-skill-choose='0']").trigger("click");
		expect(skillPickerState.choose).toHaveBeenCalledWith({ name: "writer" });
		await wrapper.get("[data-skill-remove='writer']").trigger("click");
		expect(skillPickerState.remove).toHaveBeenCalledWith("writer");

		// Upload refusal with server error message -> refusalOf + giveBack.
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: "File too large" }), { status: 413, headers: { "Content-Type": "application/json" } }),
		);
		await wrapper.get("[data-act='submit-file']").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("File too large");

		// Upload non-JSON 500 error -> fallback error message.
		fetchMock.mockResolvedValueOnce(new Response("bad", { status: 500 }));
		await wrapper.get("[data-act='submit-file']").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain('"doc.txt" could not be uploaded.');

		// Upload success -> sends file part.
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ mediaType: "text/plain", name: "doc.txt", url: "/files/doc.txt" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await wrapper.get("[data-act='submit-file']").trigger("click");
		await flushPromises();
		expect(chatControl.sendMessage).toHaveBeenCalled();

		// Out of credits: send gives back skills/citations and returns without sending.
		accountMe.value = {
			...accountMe.value!,
			credits: { ...accountMe.value!.credits, remaining: 0 },
		};
		skillPickerState.chosen.value = ["writer"];
		await nextTick();
		chatControl.sendMessage.mockClear();
		await wrapper.get("[data-act='submit-text']").trigger("click");
		await flushPromises();
		expect(chatControl.sendMessage).not.toHaveBeenCalled();
		expect(skillPickerState.chosen.value).toEqual(["writer"]);
		accountMe.value = {
			...accountMe.value!,
			credits: { ...accountMe.value!.credits, remaining: 50 },
		};
		await nextTick();

		// Stop run handles rejected stop POST gracefully and calls stop().
		stopPostMock.mockRejectedValueOnce(new Error("offline"));
		await wrapper.get("[data-act='stop']").trigger("click");
		await flushPromises();
		expect(chatControl.stop).toHaveBeenCalledTimes(1);

		// LazyChat callbacks: prepareSendMessagesRequest, onFinish, onError, onData (THREAD_CHANGED), patientFetch.
		const opts = chatControl.getLastOptions()!;
		const req = opts.transport.options.prepareSendMessagesRequest({ id: "t-send", messages: [] });
		expect(req.body.id).toBe("t-send");

		opts.onFinish?.({ isAbort: false, isDisconnect: false, isError: false });
		expect(wrapper.emitted("saved")).toHaveLength(1);
		opts.onError?.(new Error("fail"));
		expect(wrapper.emitted("refused")).toHaveLength(1);
		expect(workspaceState.recheck).toHaveBeenCalled();

		// patientFetch: POST passes through; GET retries 502 once then succeeds; aborted GET throws.
		fetchMock.mockResolvedValueOnce(new Response("ok", { status: 200 }));
		const postRes = await opts.transport.options.fetch("/api/chat", { method: "POST" });
		expect(postRes.status).toBe(200);

		vi.useFakeTimers();
		fetchMock
			.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
			.mockResolvedValueOnce(new Response("ok", { status: 200 }));
		const retryPromise = opts.transport.options.fetch("/api/chat/stream");
		await vi.advanceTimersByTimeAsync(600);
		expect((await retryPromise).status).toBe(200);
		vi.useRealTimers();

		// From the second failure on, the page says that it cannot reach the server.
		vi.useFakeTimers();
		fetchMock.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("ok"));
		const reconnecting = opts.transport.options.fetch("/api/chat/stream");
		await vi.advanceTimersByTimeAsync(400);
		expect(wrapper.html()).not.toContain("reach the server");
		await vi.advanceTimersByTimeAsync(200);
		expect(wrapper.html()).toContain("Can’t reach the server. Trying again");
		await vi.advanceTimersByTimeAsync(1_000);
		await reconnecting;
		vi.useRealTimers();
		await nextTick();
		expect(wrapper.html()).not.toContain("reach the server");

		const ac = new AbortController();
		ac.abort();
		fetchMock.mockRejectedValueOnce(new Error("aborted"));
		await expect(opts.transport.options.fetch("/api/chat/stream", { signal: ac.signal })).rejects.toThrow("aborted");

		// Busy -> THREAD_CHANGED -> idle reloads thread; thinking + endsInSteps; unmounting while busy remembers running=true.
		opts.onData?.({ type: "other" });
		opts.onData?.({ type: THREAD_CHANGED, data: { unsent: true } });
		chatControl.status.value = "streaming";
		thinkingState.thinking.value = true;
		await nextTick();
		await flushPromises();

		// Exercise endsInSteps variants while thinking is true on assistant message, plus thinkingAlone on user message.
		const stepCases: UIMessage["parts"][] = [
			[],
			[{ type: "reasoning", text: "hm" }],
			[{ type: "text", text: "hello" }],
			[{ type: "tool-write_artifact", toolCallId: "x", state: "output-available", input: {}, output: {} } as UIMessage["parts"][number]],
			[{ type: "tool-ask_sources", toolCallId: "x", state: "output-available", input: {}, output: { found: true } } as UIMessage["parts"][number]],
			[{ type: "tool-web_search", toolCallId: "x", state: "output-available", input: {}, output: {} } as UIMessage["parts"][number]],
		];
		for (const parts of stepCases) {
			chatControl.messages.value = [userMsg("u-res", "Research this"), assistantMsg("a-step", parts)];
			await nextTick();
		}
		chatControl.messages.value = [userMsg("u-alone", "Waiting for reply")];
		await nextTick();
		expect(wrapper.find("[data-stub='loader']").exists()).toBe(true);

		chatControl.status.value = "ready";
		await nextTick();
		expect(threadMocks.reload).toHaveBeenCalledWith("t-send");

		// Unmount while busy remembers running: true.
		chatControl.status.value = "streaming";
		await nextTick();
		wrapper.unmount();
		expect(threadMocks.remember).toHaveBeenCalledWith("t-send", expect.objectContaining({ running: true }));
		expect(threadMocks.chatBusy.value).toBe(false);
	});

	it("renders a message the prompt rail asks for when it is above the messages on screen", async () => {
		const initial: UIMessage[] = [];
		for (let i = 0; i < 8; i++) initial.push(userMsg(`u${i}`, `Question ${i}`), assistantMsg(`a${i}`, [{ type: "text", text: `Answer ${i}` }]));
		const wrapper = mount(ChatView, { props: { threadId: "t-rail", initialMessages: initial }, attachTo: document.body });
		await flushPromises();
		const rendered = () => wrapper.findAll("[message-id]").map((item) => item.attributes("message-id"));
		const ask = async (id: string) => {
			await wrapper.get(`[data-rail-reveal='${id}']`).trigger("click");
			await nextTick();
			return wrapper.get(`[data-rail-reveal='${id}']`).attributes("data-revealed");
		};

		// 16 messages: the newest 12 show, from u2. The rail lists all eight prompts.
		expect(rendered()).not.toContain("u1");
		expect(wrapper.findAll("[data-rail-reveal]")).toHaveLength(8);

		// On screen already: nothing changes.
		expect(await ask("u5")).toBe("false");
		expect(rendered()).not.toContain("u1");

		// Above the messages on screen: its turn and every one after it render.
		expect(await ask("u1")).toBe("true");
		expect(rendered()).toContain("u1");
		expect(rendered()).not.toContain("u0");
		expect(wrapper.text()).toContain("Show earlier messages (2)");

		wrapper.unmount();
	});

	it("handles workspace firstMessage handover on mount and Retry alert on failedBefore", async () => {
		workspaceState.firstMessage = {
			text: "First workspace question",
			files: [],
			skills: ["writer"],
			model: "claude-sonnet",
			web: { web: true, research: false },
			from: { left: 100, bottom: 200 },
		};
		const animateSpy = vi.fn();
		Element.prototype.animate = animateSpy;

		const wrapper = mount(ChatView, {
			props: { threadId: "t-first", initialMessages: [], failed: true },
			attachTo: document.body,
		});
		await flushPromises();
		await nextTick();

		expect(chatControl.sendMessage).toHaveBeenCalled();
		expect(animateSpy).toHaveBeenCalled();

		// Retry button on failedBefore alert calls regenerate().
		await wrapper.get("[data-alert-action='Retry']").trigger("click");
		expect(chatControl.regenerate).toHaveBeenCalledTimes(1);

		wrapper.unmount();
	});

	it("renders landing empty state and suggestions, transitions out on first message, and updates queue editing", async () => {
		const wrapper = mount(ChatView, {
			props: { threadId: "t-land", initialMessages: [] },
			attachTo: document.body,
		});
		await flushPromises();
		await nextTick();

		expect(wrapper.find("[data-stub='ConversationEmptyState']").exists()).toBe(true);
		const suggestions = wrapper.findAll("[data-suggestion]");
		expect(suggestions.length).toBeGreaterThan(0);

		// Click a suggestion -> sends its text.
		await suggestions[0]!.trigger("click");
		await flushPromises();
		expect(chatControl.sendMessage).toHaveBeenCalled();

		// Emit update:editing on PromptInputQueue.
		await wrapper.get("[data-stub='prompt-input-queue']").trigger("click");

		// Transition landing -> conversation triggers watch(landing), settleFooter, and pinInPlace.
		chatControl.messages.value = [userMsg("u1", "Hello")];
		await nextTick();
		await flushPromises();
		expect(wrapper.find("[data-stub='Conversation']").exists()).toBe(true);

		wrapper.unmount();
	});
});
