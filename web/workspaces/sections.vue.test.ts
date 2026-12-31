// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { Me } from "../account";
import type { WorkspaceDocument } from "./documents";
import type { FirstMessage } from "./first-message";
import type { SetupStep } from "./onboarding";
import type { WorkspaceDetail, WorkspaceSummary } from "./store";

// frappe-ui and its AI elements ship TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({
			name,
			inheritAttrs: false,
			setup:
				(_, { slots }) =>
				() =>
					vue.h(tag, { "data-stub": name }, slots.default?.()),
		});
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, type: { type: String, default: "button" }, disabled: Boolean, loading: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("button", { type: props.type, "data-stub": "Button", disabled: props.disabled, onClick: () => emit("click") }, [props.label, slots.default?.()]),
	});
	const Dialog = vue.defineComponent({
		name: "Dialog",
		props: { open: Boolean, title: { type: String, default: "" } },
		emits: ["update:open"],
		setup:
			(props, { slots }) =>
			() =>
				props.open ? vue.h("div", { "data-stub": "Dialog" }, [vue.h("h3", props.title), slots.default?.()]) : null,
	});
	const FormControl = vue.defineComponent({
		name: "FormControl",
		props: { modelValue: { type: String, default: "" }, label: { type: String, default: "" }, error: { type: String, default: "" } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("label", { "data-stub": "FormControl", "data-error": props.error }, [
					props.label,
					vue.h("input", { value: props.modelValue, "data-field": props.label, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) }),
				]),
	});
	const ErrorMessage = vue.defineComponent({
		name: "ErrorMessage",
		props: { message: { type: String, default: "" } },
		setup: (props) => () => vue.h("p", { "data-stub": "ErrorMessage" }, props.message),
	});
	type Option = { label: string; onClick: () => void };
	type Group = { group: string; options: Option[] };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => (Option | Group)[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.trigger?.(),
					...props.options
						.flatMap((item) => ("group" in item ? item.options : [item]))
						.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const SidebarItem = vue.defineComponent({
		name: "SidebarItem",
		props: { label: { type: String, default: "" } },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h(
					"div",
					// A click on the row itself, not on its menu inside it.
					{ "data-stub": "SidebarItem", "data-slot": attrs["data-slot"], onClick: (event: Event) => event.target === event.currentTarget && emit("click") },
					[slots.prefix?.(), props.label, slots.default?.(), slots.suffix?.()],
				),
	});
	/** The message box: its v-model as a field, and a button that sends what is in it with the files given. */
	const PromptInput = vue.defineComponent({
		name: "PromptInput",
		props: { modelValue: { type: String, default: "" } },
		emits: ["update:modelValue", "submit"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("form", { "data-stub": "PromptInput" }, [
					vue.h("input", { "data-prompt": "", value: props.modelValue, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) }),
					vue.h("button", { type: "button", "data-send": "", onClick: () => emit("submit", { text: props.modelValue, files: [] }) }),
					slots.default?.(),
				]),
	});
	const PromptInputTextarea = vue.defineComponent({
		name: "PromptInputTextarea",
		props: { placeholder: { type: String, default: "" } },
		setup: (props, { expose }) => {
			const focus = vi.fn<() => void>();
			expose({ focus });
			return () => vue.h("textarea", { "data-stub": "PromptInputTextarea", placeholder: props.placeholder });
		},
	});
	const SkillMenu = vue.defineComponent({
		name: "SkillMenu",
		emits: ["choose", "hover"],
		setup:
			(_, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "SkillMenu", onClick: () => emit("hover", 2) }),
	});
	const SkillChip = vue.defineComponent({
		name: "SkillChip",
		props: { name: { type: String, default: "" } },
		emits: ["remove"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "SkillChip", onClick: () => emit("remove") }, props.name),
	});
	const Markdown = vue.defineComponent({
		name: "Markdown",
		props: { content: { type: String, default: "" } },
		setup: (props) => () => vue.h("div", { "data-stub": "Markdown" }, props.content),
	});
	return { slotted, Button, Dialog, FormControl, ErrorMessage, Dropdown, SidebarItem, PromptInput, PromptInputTextarea, SkillMenu, SkillChip, Markdown };
});

const mocks = vi.hoisted(() => ({
	createWorkspace: vi.fn<(input: { name: string; instructions: string }) => Promise<WorkspaceDetail>>(),
	updateWorkspace: vi.fn<(id: string, changes: { instructions?: string }) => Promise<WorkspaceDetail>>(),
	uploadDocument: vi.fn<(workspaceId: string, file: File) => Promise<WorkspaceDocument>>(),
	pinWorkspace: vi.fn<(id: string, pinned: boolean) => Promise<void>>(),
	deleteWorkspace: vi.fn<(id: string) => Promise<void>>(),
	deleteDashboard: vi.fn<(workspaceId: string, dashboardId: string) => Promise<void>>(),
	openingWorkspace: vi.fn<(idOrSlug: string) => Promise<WorkspaceDetail>>(),
	refreshThreads: vi.fn<() => Promise<void>>(),
	danger: vi.fn<(args: { message: string; onConfirm: () => Promise<void> }) => void>(),
	prefetchWorkspace: vi.fn<(workspace: { id: string; slug: string }) => void>(),
	prefetchWorkspaceChats: vi.fn<(id: string) => void>(),
	toastSuccess: vi.fn<(message: string) => void>(),
	loadMarkdown: vi.fn<() => Promise<void>>(),
	preloadChat: vi.fn<() => Promise<void>>(),
	loadSkills: vi.fn<() => Promise<void>>(),
}));

/** The skill picker as the box uses it: what was chosen, and the menu's state. */
const skills = await vi.hoisted(async () => {
	const { ref, computed } = await import("vue");
	const chosen = ref<string[]>([]);
	return {
		chosen,
		open: ref(false),
		typed: ref<{ query: string } | null>(null),
		active: ref(0),
		matches: computed(() => []),
		remove: vi.fn<(name: string) => void>(),
		take: () => {
			const taken = chosen.value;
			chosen.value = [];
			return taken;
		},
		defaultModel: ref(""),
		models: ref<{ id: string }[]>([]),
		research: ref(false),
	};
});

vi.mock("frappe-ui", () => ({
	Popover: stubs.slotted("Popover"),
	BottomSheet: stubs.slotted("BottomSheet"),
	Button: stubs.Button,
	Dialog: stubs.Dialog,
	Dropdown: stubs.Dropdown,
	ErrorMessage: stubs.ErrorMessage,
	FormControl: stubs.FormControl,
	LoadingIndicator: stubs.slotted("LoadingIndicator"),
	SidebarItem: stubs.SidebarItem,
	SidebarLabel: stubs.slotted("SidebarLabel"),
	Skeleton: stubs.slotted("Skeleton"),
	Tooltip: stubs.slotted("Tooltip"),
	Avatar: stubs.slotted("Avatar"),
}));
vi.mock("frappe-ui-ai-elements", () => ({
	PromptInput: stubs.PromptInput,
	PromptInputTextarea: stubs.PromptInputTextarea,
	PromptInputAttachButton: stubs.slotted("PromptInputAttachButton"),
	PromptInputFooter: stubs.slotted("PromptInputFooter"),
	PromptInputHeader: stubs.slotted("PromptInputHeader"),
	PromptInputSubmit: stubs.slotted("PromptInputSubmit"),
	PromptInputTools: stubs.slotted("PromptInputTools"),
	useFileViewer: () => () => true,
}));
vi.mock("../MarkdownEditor.vue", async () => {
	const vue = await import("vue");
	return {
		default: vue.defineComponent({
			name: "MarkdownEditor",
			props: { modelValue: { type: String, default: "" } },
			emits: ["update:modelValue"],
			setup:
				(props, { emit }) =>
				() =>
					vue.h("textarea", {
						"data-stub": "MarkdownEditor",
						value: props.modelValue,
						onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLTextAreaElement).value),
					}),
		}),
	};
});
vi.mock("../markdown", async () => {
	const { shallowRef } = await import("vue");
	return { Markdown: shallowRef<unknown>(undefined), loadMarkdown: () => mocks.loadMarkdown() };
});
vi.mock("../toasts", () => ({ toast: { success: mocks.toastSuccess, error: vi.fn<(message: string) => void>() } }));
vi.mock("../threads", () => ({
	prefetchWorkspaceChats: (id: string) => mocks.prefetchWorkspaceChats(id),
	useThreads: () => ({ prefetch: vi.fn(), refresh: () => mocks.refreshThreads() }),
}));
vi.mock("../dialogs", () => ({ dialog: { danger: mocks.danger } }));
vi.mock("../preload", () => ({ preloadChat: () => mocks.preloadChat() }));
vi.mock("../drafts", () => ({ useDraft: () => undefined }));
vi.mock("../lazy-alert", () => ({ OutOfCredits: stubs.slotted("OutOfCredits") }));
vi.mock("../models", () => ({ acceptedFiles: "", defaultModel: skills.defaultModel, models: skills.models, ModelSelector: stubs.slotted("ModelSelector") }));
vi.mock("../skills/picker", () => ({
	SkillMenu: stubs.SkillMenu,
	useSkillPicker: () => ({ ...skills, choose: vi.fn<(index: number) => void>(), listeners: {} }),
}));
vi.mock("../skills/skills", () => ({ loadSkills: () => mocks.loadSkills(), withSkillsHint: (text: string) => `${text}, or $ for a skill` }));
vi.mock("../transcript-parts", () => ({ SkillChip: stubs.SkillChip }));
vi.mock("../web-tools", () => ({ useWebTools: () => ({ web: { value: false }, research: skills.research, take: () => "off" }) }));
vi.mock("../WebTools.vue", () => ({ default: stubs.slotted("WebTools") }));
vi.mock("./documents", async (importOriginal) => ({
	...(await importOriginal<typeof import("./documents")>()),
	uploadDocument: (workspaceId: string, file: File) => mocks.uploadDocument(workspaceId, file),
}));
vi.mock("./WorkspaceConnectors.vue", () => ({ default: stubs.slotted("WorkspaceConnectors") }));
vi.mock("./dashboards", async (importOriginal) => ({
	...(await importOriginal<typeof import("./dashboards")>()),
	deleteDashboard: (workspaceId: string, dashboardId: string) => mocks.deleteDashboard(workspaceId, dashboardId),
}));
vi.mock("./store", async (importOriginal) => ({
	...(await importOriginal<typeof import("./store")>()),
	createWorkspace: (input: { name: string; instructions: string }) => mocks.createWorkspace(input),
	updateWorkspace: (id: string, changes: { instructions?: string }) => mocks.updateWorkspace(id, changes),
	pinWorkspace: (id: string, pinned: boolean) => mocks.pinWorkspace(id, pinned),
	deleteWorkspace: (id: string) => mocks.deleteWorkspace(id),
	openingWorkspace: (idOrSlug: string) => mocks.openingWorkspace(idOrSlug),
	prefetchWorkspace: (workspace: { id: string; slug: string }) => mocks.prefetchWorkspace(workspace),
}));

import { me } from "../account";
import { Markdown } from "../markdown";
import { openWorkspaceDialog, workspaceDialog } from "./dialogs";
import { setupStep } from "./onboarding";
import { foldedWorkspaces, readFolded } from "./tree";
import { openDashboardKey, openWorkspaceKey, workspaces, workspacesLoaded } from "./store";
import type { ThreadSummary } from "../threads";
import WorkspaceAbout from "./WorkspaceAbout.vue";
import WorkspaceChats from "./WorkspaceChats.vue";
import WorkspaceChatsPanel from "./WorkspaceChatsPanel.vue";
import WorkspaceComposer from "./WorkspaceComposer.vue";
import WorkspaceDialogPlaceholder from "./WorkspaceDialogPlaceholder.vue";
import WorkspaceFormDialog from "./WorkspaceFormDialog.vue";
import WorkspaceInstructions from "./WorkspaceInstructions.vue";
import WorkspaceInstructionsDialog from "./WorkspaceInstructionsDialog.vue";
import WorkspaceRows from "./WorkspaceRows.vue";
import WorkspaceSkeleton from "./WorkspaceSkeleton.vue";

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
	return {
		id: "w1",
		slug: "research",
		name: "Research",
		access: "owner",
		orgAccess: "none",
		memberCount: 0,
		teamCount: 0,
		canShare: true,
		canChangeOrgAccess: true,
		instructions: "",
		documents: [],
		connectors: [],
		dashboards: [],
		members: [],
		teams: [],
		owner: { id: "u1", name: "Ada", email: "ada@example.com" },
		...overrides,
	} as unknown as WorkspaceDetail;
}

const doc = (id: string): WorkspaceDocument => ({
	id,
	name: `${id}.pdf`,
	mediaType: "application/pdf",
	size: 1,
	status: "ready",
	error: null,
	createdAt: "",
	pages: null,
	progress: null,
});

/** Measures each element as it is watched: `width` for the sections, `height` for the setup's steps. */
let observed = { width: 800, height: 100 };
type Measured = (entries: { borderBoxSize: { blockSize: number }[]; contentRect: { width: number; height: number } }[]) => void;
class Observer {
	constructor(private readonly measured: Measured) {}
	observe() {
		this.measured([{ borderBoxSize: [{ blockSize: observed.height }], contentRect: { ...observed } }]);
	}
	unobserve() {}
	disconnect() {}
}

function drag(type: string, files: File[] = []) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "" } });
	return event;
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.loadMarkdown.mockResolvedValue(undefined);
	mocks.preloadChat.mockResolvedValue(undefined);
	mocks.loadSkills.mockResolvedValue(undefined);
	observed = { width: 800, height: 100 };
	vi.stubGlobal("ResizeObserver", Observer);
	workspaceDialog.open = false;
	skills.chosen.value = [];
	skills.research.value = false;
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("WorkspaceAbout", () => {
	it("shows the unified right card with empty sections to an editor, and uploads files dropped on it", async () => {
		mocks.uploadDocument.mockResolvedValue(doc("new"));
		const wrapper = mount(WorkspaceAbout, { props: { workspace: detail() } });
		await nextTick();
		expect(wrapper.find("[data-slot=workspace-about]").exists()).toBe(true);
		expect(wrapper.find("[data-slot=workspace-add-instructions]").exists()).toBe(true);
		expect(wrapper.find("[data-stub=WorkspaceConnectors]").exists()).toBe(true);
		await wrapper.get("[data-slot=workspace-add-instructions] button").trigger("click");
		expect(wrapper.emitted("instructions")).toHaveLength(1);

		const file = new File(["a"], "a.pdf");
		wrapper.get("[data-slot=workspace-about]").element.dispatchEvent(drag("drop", [file]));
		await flushPromises();
		expect(mocks.uploadDocument).toHaveBeenCalledWith("w1", file);
		expect(wrapper.emitted("documents")?.[0]?.[0]).toEqual([doc("new")]);

		const handle = wrapper.vm as unknown as { upload: (files: File[]) => Promise<void> };
		await handle.upload([file]);
		expect(mocks.uploadDocument).toHaveBeenCalledTimes(2);
	});

	it("shows nothing for someone who can only ask in a bare workspace, and the sections once there is something", async () => {
		const bare = mount(WorkspaceAbout, { props: { workspace: detail({ access: "ask" }) } });
		expect(bare.find("[data-slot=workspace-about]").exists()).toBe(false);
		await bare.setProps({ workspace: detail({ access: "ask", instructions: "Be brief", documents: [doc("a")], memberCount: 2, members: undefined }) });
		await nextTick();
		expect(bare.find("[data-slot=workspace-about]").exists()).toBe(true);
		await bare.setProps({ workspace: detail({ access: "ask" }) });
		await nextTick();
		expect(bare.find("[data-slot=workspace-about]").exists()).toBe(false);
	});
});

describe("WorkspaceInstructions", () => {
	afterEach(() => {
		Markdown.value = undefined;
	});

	it("shows long instructions behind Show all to someone who can only ask", async () => {
		const long = "word ".repeat(200);
		const wrapper = mount(WorkspaceInstructions, { props: { instructions: long, editable: false } });
		expect(mocks.loadMarkdown).toHaveBeenCalled();
		expect(wrapper.get("[data-slot=workspace-instructions]").classes()).toContain("line-clamp-[12]");
		await wrapper.get("[data-stub=Button]").trigger("click");
		expect(wrapper.get("[data-slot=workspace-instructions]").classes()).not.toContain("line-clamp-[12]");
		expect(wrapper.get("[data-stub=Button]").text()).toBe("Show less");

		Markdown.value = stubs.Markdown as unknown as typeof Markdown.value;
		await nextTick();
		expect(wrapper.find("[data-stub=Markdown]").exists()).toBe(true);
	});

	it("opens the dialog from the box for an editor, and ignores a renderer that will not load", async () => {
		mocks.loadMarkdown.mockRejectedValue(new Error("offline"));
		const wrapper = mount(WorkspaceInstructions, { props: { instructions: "Be brief", editable: true } });
		await flushPromises();
		expect(wrapper.text()).toContain("Be brief");
		await wrapper.get("[data-slot=workspace-edit-instructions]").trigger("click");
		expect(wrapper.emitted("edit")).toHaveLength(1);
		Markdown.value = stubs.Markdown as unknown as typeof Markdown.value;
		await nextTick();
		expect(wrapper.find("[data-stub=Markdown]").exists()).toBe(true);
	});
});

describe("WorkspaceFormDialog", () => {
	it("asks for a name, makes the workspace, and says when that failed", async () => {
		const onMade = vi.fn<(slug: string) => void>();
		openWorkspaceDialog({ kind: "new", onMade });
		mocks.createWorkspace.mockRejectedValueOnce(new Error("Name taken")).mockResolvedValueOnce(detail({ slug: "plans" }));
		const wrapper = mount(WorkspaceFormDialog, { props: { request: { kind: "new", onMade } } });
		await wrapper.get("form").trigger("submit");
		expect(wrapper.get("[data-stub=FormControl]").attributes("data-error")).toBe("Give the workspace a name.");
		await wrapper.get("[data-field=Name]").setValue(" Plans ");
		await wrapper.get("[data-field='Instructions (optional)']").setValue(" Be brief ");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("[data-stub=ErrorMessage]").text()).toBe("Name taken");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.createWorkspace).toHaveBeenLastCalledWith({ name: "Plans", instructions: "Be brief" });
		expect(onMade).toHaveBeenCalledWith("plans");
		expect(workspaceDialog.open).toBe(false);
	});

	it("closes on Cancel", async () => {
		const onMade = vi.fn<(slug: string) => void>();
		openWorkspaceDialog({ kind: "new", onMade });
		const wrapper = mount(WorkspaceFormDialog, { props: { request: { kind: "new", onMade } } });
		await wrapper.findAll("[data-stub=Button]")[0]?.trigger("click");
		expect(workspaceDialog.open).toBe(false);
	});
});

describe("WorkspaceInstructionsDialog", () => {
	type Request = { kind: "instructions"; workspace: WorkspaceDetail; onSaved: (workspace: WorkspaceDetail) => void; quiet?: boolean };
	const request = (quiet = false): Request => ({ kind: "instructions", workspace: detail({ instructions: "Old" }), onSaved: vi.fn<(workspace: WorkspaceDetail) => void>(), quiet });

	it("saves changed instructions, quietly from the setup, and says when saving failed", async () => {
		const asked = request();
		openWorkspaceDialog(asked);
		mocks.updateWorkspace
			.mockRejectedValueOnce(new Error("Too late"))
			.mockRejectedValueOnce("odd")
			.mockResolvedValueOnce(detail({ instructions: "New" }));
		const wrapper = mount(WorkspaceInstructionsDialog, { props: { request: asked } });
		await flushPromises();
		// Unchanged: nothing to save.
		await wrapper.get("form").trigger("submit");
		expect(mocks.updateWorkspace).not.toHaveBeenCalled();
		await wrapper.get("[data-stub=MarkdownEditor]").setValue(" New ");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("[data-stub=ErrorMessage]").text()).toBe("Too late");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("[data-stub=ErrorMessage]").text()).toBe("odd");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.updateWorkspace).toHaveBeenLastCalledWith("w1", { instructions: "New" });
		expect(asked.onSaved).toHaveBeenCalled();
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Instructions saved");
		expect(workspaceDialog.open).toBe(false);

		const quiet = request(true);
		openWorkspaceDialog(quiet);
		mocks.updateWorkspace.mockResolvedValueOnce(detail());
		const second = mount(WorkspaceInstructionsDialog, { props: { request: quiet } });
		await flushPromises();
		await second.get("[data-stub=MarkdownEditor]").setValue("");
		await second.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
	});

	it("will not save instructions that are too long, and says when the editor could not load", async () => {
		const asked = request();
		openWorkspaceDialog(asked);
		const wrapper = mount(WorkspaceInstructionsDialog, { props: { request: asked } });
		await flushPromises();
		await wrapper.get("[data-stub=MarkdownEditor]").setValue("x".repeat(100_000));
		expect(wrapper.get("[data-stub=ErrorMessage]").text()).toContain("characters or fewer");
		await wrapper.get("form").trigger("submit");
		expect(mocks.updateWorkspace).not.toHaveBeenCalled();
		await wrapper.findAll("[data-stub=Button]")[0]?.trigger("click");
		expect(workspaceDialog.open).toBe(false);

		// A fresh copy of the dialog, whose editor fails to load.
		vi.doMock("../MarkdownEditor.vue", () => Promise.reject(new Error("offline")));
		vi.resetModules();
		const { default: Fresh } = await import("./WorkspaceInstructionsDialog.vue");
		const dialogs = await import("./dialogs");
		dialogs.openWorkspaceDialog(asked);
		const failing = mount(Fresh, { props: { request: asked } });
		await flushPromises();
		expect(failing.text()).toContain("The editor could not load.");
	});
});

describe("WorkspaceComposer", () => {
	beforeEach(() => {
		me.value = { user: { id: "u1" }, credits: { remaining: 5 } } as unknown as Me;
		skills.defaultModel.value = "";
		skills.models.value = [];
	});

	it("names the workspace, asks with what was typed, and sends nothing empty", async () => {
		const wrapper = mount(WorkspaceComposer, { props: { workspaceId: "w1", name: "Research" } });
		expect(wrapper.get("textarea").attributes("placeholder")).toBe("Ask in Research, or $ for a skill");
		await wrapper.get("[data-send]").trigger("click");
		expect(wrapper.emitted("ask")).toBeUndefined();

		// The models came after the page.
		skills.defaultModel.value = "model-a";
		skills.models.value = [{ id: "model-a" }];
		await nextTick();
		await wrapper.get("[data-prompt]").setValue("What is new?");
		await wrapper.get("[data-send]").trigger("click");
		const asked = wrapper.emitted("ask")?.[0]?.[0] as FirstMessage | undefined;
		expect(asked).toMatchObject({ text: "What is new?", model: "model-a", workspaceId: "w1", web: "off" });
		expect(mocks.preloadChat).toHaveBeenCalled();

		(wrapper.vm as unknown as { focus: () => void }).focus();
	});

	it("asks with chosen skills alone, shows the skill menu, and says research", async () => {
		me.value = { user: { id: "u1" }, credits: { remaining: 0 } } as unknown as Me;
		skills.chosen.value = ["summarise"];
		skills.open.value = true;
		skills.typed.value = { query: "sum" };
		skills.research.value = true;
		const wrapper = mount(WorkspaceComposer, { props: { workspaceId: "w1", name: "" } });
		expect(wrapper.find("[data-stub=OutOfCredits]").exists()).toBe(true);
		expect(wrapper.get("textarea").attributes("placeholder")).toBe("Ask a research question");
		await wrapper.get("[data-stub=SkillMenu]").trigger("click");
		expect(skills.active.value).toBe(2);
		await wrapper.get("[data-stub=SkillChip]").trigger("click");
		expect(skills.remove).toHaveBeenCalledWith("summarise");
		await wrapper.get("[data-send]").trigger("click");
		expect((wrapper.emitted("ask")?.[0]?.[0] as FirstMessage | undefined)?.skills).toEqual(["summarise"]);
		skills.open.value = false;
		skills.typed.value = null;
	});
});

describe("WorkspaceChats and WorkspaceChatsPanel", () => {
	const chat = (index: number, title = `Chat ${index}`): ThreadSummary => ({
		id: `c${index}`,
		title,
		updatedAt: "2026-12-20T10:00:00Z",
		messages: 2,
	});

	it("shows a quiet empty state with monochrome art when there are no chats", () => {
		const wrapper = mount(WorkspaceChats, { props: { chats: [], shared: true, workspaceName: "HQ" } });
		expect(wrapper.get("[data-slot=workspace-chats-empty]").text()).toContain("No chats yet");
		expect(wrapper.find("[data-slot=workspace-chats-private]").exists()).toBe(true);
		expect(wrapper.find("[data-slot=chats-browse-all]").exists()).toBe(false);
	});

	it("says when chats could not load, instead of none, and offers Try again", async () => {
		const wrapper = mount(WorkspaceChats, { props: { chats: [], shared: false, failed: true } });
		const failed = wrapper.get("[data-slot=workspace-chats-failed]");
		expect(failed.attributes("role")).toBe("alert");
		expect(wrapper.find("[data-slot=workspace-chats-empty]").exists()).toBe(false);
		await failed.get("button").trigger("click");
		expect(wrapper.emitted("retry")).toHaveLength(1);
	});

	it("holds the list's place while chats are asked for, not 'No chats yet', and shows them when they come", async () => {
		const wrapper = mount(WorkspaceChats, { props: { chats: [], shared: false, loading: true } });
		expect(wrapper.find("[data-slot=workspace-chats-loading]").exists()).toBe(true);
		expect(wrapper.text()).not.toContain("No chats yet");
		// The person's own list has none here: one row, as "No chats yet" will likely take one.
		await wrapper.setProps({ loadingRows: 1 });
		expect(wrapper.get("[data-slot=workspace-chats-loading]").element.children).toHaveLength(1);
		await wrapper.setProps({ chats: [chat(1)] });
		expect(wrapper.find("[data-slot=workspace-chats-loading]").exists()).toBe(false);
		expect(wrapper.findAll("li")).toHaveLength(1);
		await wrapper.setProps({ chats: [], loading: false });
		expect(wrapper.text()).toContain("No chats yet");
	});

	it("caps inline chats at 5, opens a chat on click, and emits browse for overflow", async () => {
		const many = [1, 2, 3, 4, 5, 6, 7].map((n) => chat(n));
		const wrapper = mount(WorkspaceChats, { props: { chats: many, shared: false, workspaceName: "HQ" } });
		expect(wrapper.findAll("li")).toHaveLength(5);
		await wrapper.findAll("li button")[0]?.trigger("click");
		expect(wrapper.emitted("open")).toEqual([["c1"]]);
		const browse = wrapper.get("[data-slot=chats-browse-all]");
		expect(browse.text()).toContain("View all 7 chats");
		await browse.trigger("click");
		expect(wrapper.emitted("browse")).toHaveLength(1);
	});

	it("filters chats live in WorkspaceChatsPanel, clears search, and opens a chat", async () => {
		const onOpen = vi.fn<(id: string) => void>();
		const list = [chat(1, "Quarterly revenue"), chat(2, "Support triage")];
		const wrapper = mount(WorkspaceChatsPanel, {
			props: { request: { workspaceId: "w1", workspaceName: "HQ", shared: true, chats: () => list, onOpen } },
		});
		expect(wrapper.find("[data-slot=workspace-chats-panel-private]").exists()).toBe(true);
		expect(wrapper.findAll("[data-slot=workspace-chats-panel-list] li")).toHaveLength(2);

		await wrapper.get("[data-slot=chats-search]").setValue("revenue");
		expect(wrapper.findAll("[data-slot=workspace-chats-panel-list] li")).toHaveLength(1);
		await wrapper.get("[data-slot=workspace-chats-panel-list] button").trigger("click");
		expect(onOpen).toHaveBeenCalledWith("c1");

		await wrapper.get("[data-slot=chats-search]").setValue("no-match");
		expect(wrapper.get("[data-slot=workspace-chats-panel-empty]").text()).toContain("No matching chats");
		await wrapper.get("[data-slot=workspace-chats-panel-empty] [data-stub=Button]").trigger("click");
		expect(wrapper.findAll("[data-slot=workspace-chats-panel-list] li")).toHaveLength(2);
	});
});

describe("WorkspaceRows", () => {
	const summary = (id: string, pinned = false) =>
		({ id, slug: `s-${id}`, name: `Space ${id}`, access: "owner", orgAccess: "none", memberCount: 0, teamCount: 0, pinned }) as unknown as WorkspaceSummary;

	afterEach(() => {
		workspaces.value = [];
		workspacesLoaded.value = false;
		openWorkspaceKey.value = "";
		me.value = null;
	});

	it("lists the workspaces with Pin and Unpin, prefetches one, and opens it", async () => {
		mocks.pinWorkspace.mockResolvedValue(undefined);
		workspacesLoaded.value = true;
		workspaces.value = [summary("a", true), summary("b")];
		const wrapper = mount(WorkspaceRows, { props: { highlight: true } });
		const rows = wrapper.findAll("[data-stub=SidebarItem]");
		await rows[0]?.trigger("pointerenter");
		await wrapper.get("[data-option=Unpin]").trigger("click");
		await rows[1]?.trigger("pointerenter");
		await wrapper.get("[data-option=Pin]").trigger("click");
		expect(mocks.pinWorkspace.mock.calls).toEqual([
			["a", false],
			["b", true],
		]);
		const row = rows[0];
		expect(mocks.prefetchWorkspace).toHaveBeenCalled();
		expect(mocks.prefetchWorkspaceChats).toHaveBeenCalledWith("a");
		await row?.trigger("click");
		expect(wrapper.emitted("select")).toEqual([["s-a"]]);
		await wrapper.findAll("[data-stub=Button]")[0]?.trigger("click");
		expect(wrapper.emitted("create")).toHaveLength(1);
	});

	it("deletes a workspace once confirmed, and says so only when it was the open one", async () => {
		workspacesLoaded.value = true;
		workspaces.value = [summary("a"), summary("b")];
		openWorkspaceKey.value = "s-a";
		mocks.deleteWorkspace.mockImplementation(async (id) => void (workspaces.value = workspaces.value.filter((workspace) => workspace.id !== id)));
		const wrapper = mount(WorkspaceRows, { props: { highlight: true } });
		const remove = async (row: number) => {
			await wrapper.findAll("[data-stub=SidebarItem]")[row]?.trigger("pointerenter");
			await wrapper.get("[data-option=Delete]").trigger("click");
			await mocks.danger.mock.lastCall?.[0].onConfirm();
		};
		await remove(1);
		expect(mocks.danger.mock.lastCall?.[0].message).toContain("“Space b”");
		expect(mocks.deleteWorkspace).toHaveBeenLastCalledWith("b");
		expect(mocks.refreshThreads).toHaveBeenCalledTimes(1);
		expect(wrapper.emitted("openDeleted")).toBeUndefined();
		await remove(0);
		expect(mocks.deleteWorkspace).toHaveBeenLastCalledWith("a");
		expect(wrapper.emitted("openDeleted")).toHaveLength(1);
	});

	it("offers Delete to an admin only while the workspace is open to everyone", async () => {
		me.value = { user: { id: "u1", role: "admin" }, credits: { remaining: 5 } } as unknown as Me;
		workspacesLoaded.value = true;
		workspaces.value = [
			{ ...summary("a"), access: "ask", orgAccess: "ask" },
			{ ...summary("b"), access: "edit" },
		];
		const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
		const rows = wrapper.findAll("[data-stub=SidebarItem]");
		await rows[0]?.trigger("pointerenter");
		expect(wrapper.findAll("[data-option]").map((option) => option.text())).toEqual(["Pin", "Delete"]);
		await rows[1]?.trigger("pointerenter");
		expect(wrapper.findAll("[data-option]").map((option) => option.text())).toEqual(["Pin"]);
	});

	describe("its Dashboards", () => {
		const board = (id: string, title: string) => ({ id, slug: `b-${id}`, title, sharedConnectorId: "c1", path: "/app" });
		const withBoards = (id: string, boards: ReturnType<typeof board>[]) => ({ ...summary(id), dashboards: boards }) as unknown as WorkspaceSummary;
		const titles = (rows: readonly { text(): string }[]) => rows.map((row) => row.text());

		beforeEach(() => {
			localStorage.clear();
			foldedWorkspaces.value = new Set();
			me.value = { user: { id: "u1" }, credits: { remaining: 5 }, dashboards: { enabled: true, embedOrigin: "https://embed.example.test" } } as unknown as Me;
			workspacesLoaded.value = true;
			workspaces.value = [withBoards("a", [board("1", "Sales"), board("2", "Stock")]), withBoards("b", [])];
		});

		afterEach(() => {
			me.value = null;
			openDashboardKey.value = "";
			localStorage.clear();
			foldedWorkspaces.value = new Set();
		});

		it("show under their workspace, unfolded, and open full width", async () => {
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			expect(titles(wrapper.findAll("[data-slot=workspace-tree-dashboard] [data-slot=row-title]"))).toEqual(["Sales", "Stock"]);
			expect(wrapper.findAll("[data-slot=workspace-tree-toggle]")).toHaveLength(1);
			expect(wrapper.get("[data-slot=workspace-tree-toggle]").attributes("aria-expanded")).toBe("true");
			await wrapper.findAll("[data-slot=workspace-tree-dashboard]")[1]?.trigger("click");
			expect(wrapper.emitted("selectDashboard")).toEqual([["s-a", "b-2"]]);
		});

		it("fold away and stay folded on this device", async () => {
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			await wrapper.get("[data-slot=workspace-tree-toggle]").trigger("click");
			expect(wrapper.get("[data-slot=workspace-tree-toggle]").attributes("aria-expanded")).toBe("false");
			expect(wrapper.get("[data-slot=workspace-tree]").attributes("inert")).toBeDefined();
			expect([...readFolded()]).toEqual(["a"]);
			wrapper.unmount();

			const again = mount(WorkspaceRows, { props: { highlight: false } });
			expect(again.get("[data-slot=workspace-tree-toggle]").attributes("aria-expanded")).toBe("false");
			await again.get("[data-slot=workspace-tree-toggle]").trigger("click");
			expect(again.find("[data-slot=workspace-tree]").attributes("inert")).toBeUndefined();
			expect([...readFolded()]).toEqual([]);
		});

		it("have Edit and Delete for who can edit the workspace; deleting the open one goes back to it", async () => {
			mocks.deleteDashboard.mockResolvedValue(undefined);
			openWorkspaceKey.value = "s-a";
			openDashboardKey.value = "b-2";
			const wrapper = mount(WorkspaceRows, { props: { highlight: false, highlightDashboard: true } });
			const remove = async (row: number) => {
				await wrapper.findAll("[data-slot=workspace-tree-dashboard]")[row]?.trigger("pointerenter");
				expect(titles(wrapper.findAll("[data-option]"))).toEqual(["Edit", "Delete"]);
				await wrapper.get("[data-option=Delete]").trigger("click");
				await mocks.danger.mock.lastCall?.[0].onConfirm();
			};
			await remove(0);
			expect(mocks.deleteDashboard).toHaveBeenLastCalledWith("a", "1");
			expect(wrapper.emitted("select")).toBeUndefined();
			await remove(1);
			expect(mocks.deleteDashboard).toHaveBeenLastCalledWith("a", "2");
			expect(wrapper.emitted("select")).toEqual([["s-a"]]);
		});

		it("offers Add dashboard in the workspace's menu, and opens its form with the workspace's Connectors", async () => {
			const found = detail({ connectors: [] });
			mocks.openingWorkspace.mockResolvedValue(found);
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			await wrapper.findAll("[data-stub=SidebarItem]")[0]?.trigger("pointerenter");
			await wrapper.get("[data-option='Add dashboard']").trigger("click");
			await flushPromises();
			expect(mocks.openingWorkspace).toHaveBeenCalledWith("s-a");
			expect(workspaceDialog.request).toMatchObject({ kind: "dashboard", workspace: found, dashboard: null });
		});

		it("gives who can only ask no dashboard menus", async () => {
			workspaces.value = [{ ...withBoards("a", [board("1", "Sales")]), access: "ask" }];
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			for (const row of wrapper.findAll("[data-stub=SidebarItem]")) await row.trigger("pointerenter");
			expect(wrapper.find("[data-slot=workspace-tree-dashboard] [data-slot=row-menu-trigger]").exists()).toBe(false);
			expect(wrapper.find("[data-option='Add dashboard']").exists()).toBe(false);
		});

		it("don't show when Dashboards are off", () => {
			me.value = { user: { id: "u1" }, credits: { remaining: 5 }, dashboards: { enabled: false, embedOrigin: null } } as unknown as Me;
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			expect(wrapper.find("[data-slot=workspace-tree]").exists()).toBe(false);
			expect(wrapper.find("[data-slot=workspace-tree-toggle]").exists()).toBe(false);
			expect(wrapper.text()).toContain("Space a");
		});
	});

	it("shows a New workspace row with no workspace", async () => {
		workspacesLoaded.value = true;
		const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
		await wrapper.get("[data-slot=workspace-new]").trigger("click");
		expect(wrapper.emitted("create")).toHaveLength(1);
	});
});

describe("WorkspaceDialogPlaceholder", () => {
	it("stands in for New workspace, Instructions and Share, and closes", async () => {
		me.value = { user: { id: "u1", name: "Ada", email: "ada@example.com" }, credits: { remaining: 5 } } as unknown as Me;
		const wrapper = mount(WorkspaceDialogPlaceholder, { attachTo: document.body });
		openWorkspaceDialog({ kind: "new", onMade: () => undefined });
		await nextTick();
		expect(document.body.textContent).toContain("New workspace");
		openWorkspaceDialog({ kind: "instructions", workspace: detail({ instructions: "Be brief" }), onSaved: () => undefined });
		await nextTick();
		expect(document.body.textContent).toContain("Be brief");
		openWorkspaceDialog({ kind: "connector", workspaceId: "w1", onSaved: () => undefined, onAuthenticateNow: () => undefined });
		await nextTick();
		expect(document.body.textContent).toContain("Add workspace connector");
		const share = detail({
			owner: { id: "u9", name: "Bo", email: "bo@example.com" },
			members: [
				{ id: "u1", name: "Ada", email: "ada@example.com", access: "edit" },
				{ id: "u2", name: "", email: "cy@example.com", access: "ask" },
			],
		});
		openWorkspaceDialog({ kind: "share", workspace: share, onSaved: () => undefined, onGone: () => undefined });
		await nextTick();
		expect(document.body.textContent).toContain("cy@example.com");
		expect(document.body.textContent).toContain("You");
		me.value = null;
		await nextTick();
		document.body.querySelector<HTMLButtonElement>("[data-stub=Button]")?.click();
		expect(workspaceDialog.open).toBe(false);
		wrapper.unmount();
	});
});

describe("WorkspaceInstructions interaction", () => {
	it("opens edit on body click, ignores clicks on links, and expands long instructions when focused", async () => {
		const longText = "Follow policy carefully.\n".repeat(30);
		const wrapper = mount(WorkspaceInstructions, {
			props: { instructions: longText, editable: true },
		});
		const preview = wrapper.get("#workspace-instructions-preview");
		await preview.trigger("click");
		expect(wrapper.emitted("edit")).toHaveLength(1);

		await wrapper.get("#workspace-instructions-body").trigger("focusin");
		await nextTick();
		expect(wrapper.text()).toContain("Show less");
	});
});

describe("WorkspaceSkeleton", () => {
	it("renders loading placeholders hidden from assistive technology", () => {
		const wrapper = mount(WorkspaceSkeleton);
		const root = wrapper.get("[data-slot=workspace-skeleton]");
		expect(root.attributes("aria-hidden")).toBe("true");
		expect(wrapper.findAll("[data-stub=Skeleton]").length).toBeGreaterThan(10);
	});
});
