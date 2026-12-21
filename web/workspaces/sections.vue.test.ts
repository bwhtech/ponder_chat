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
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => Option[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.trigger?.(),
					...props.options.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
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
vi.mock("../threads", () => ({ prefetchWorkspaceChats: (id: string) => mocks.prefetchWorkspaceChats(id) }));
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
vi.mock("./store", async (importOriginal) => ({
	...(await importOriginal<typeof import("./store")>()),
	createWorkspace: (input: { name: string; instructions: string }) => mocks.createWorkspace(input),
	updateWorkspace: (id: string, changes: { instructions?: string }) => mocks.updateWorkspace(id, changes),
	pinWorkspace: (id: string, pinned: boolean) => mocks.pinWorkspace(id, pinned),
	prefetchWorkspace: (workspace: { id: string; slug: string }) => mocks.prefetchWorkspace(workspace),
}));

import { me } from "../account";
import { Markdown } from "../markdown";
import { openWorkspaceDialog, workspaceDialog } from "./dialogs";
import { introHidden } from "./intro";
import { setupStep } from "./onboarding";
import { foldedWorkspaces, readFolded } from "./tree";
import { workspaces, workspacesLoaded } from "./store";
import WorkspaceAbout from "./WorkspaceAbout.vue";
import WorkspaceComposer from "./WorkspaceComposer.vue";
import WorkspaceDialogPlaceholder from "./WorkspaceDialogPlaceholder.vue";
import WorkspaceFormDialog from "./WorkspaceFormDialog.vue";
import WorkspaceInstructions from "./WorkspaceInstructions.vue";
import WorkspaceInstructionsDialog from "./WorkspaceInstructionsDialog.vue";
import WorkspaceOnboarding from "./WorkspaceOnboarding.vue";
import WorkspaceRows from "./WorkspaceRows.vue";
import WorkspaceSetup from "./WorkspaceSetup.vue";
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
	it("shows the empty sections to an editor, and uploads files dropped on it", async () => {
		mocks.uploadDocument.mockResolvedValue(doc("new"));
		const wrapper = mount(WorkspaceAbout, { props: { workspace: detail(), setup: false } });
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

		// While the setup cards are visible, empty sections stay hidden.
		const duringSetup = mount(WorkspaceAbout, { props: { workspace: detail(), setup: true } });
		expect(duringSetup.find("[data-slot=workspace-about]").exists()).toBe(false);
	});

	it("shows nothing for someone who can only ask in a bare workspace, and the sections once there is something", async () => {
		const bare = mount(WorkspaceAbout, { props: { workspace: detail({ access: "ask" }), setup: false } });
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

describe("WorkspaceOnboarding and WorkspaceSetup", () => {
	const steps = (workspace: WorkspaceDetail) => mount(WorkspaceOnboarding, { props: { workspace }, attachTo: document.body });

	const connector = (id = "c1") =>
		({
			id,
			scope: "workspace",
			workspaceId: "w1",
			name: "Linear",
			url: "https://mcp.linear.app/mcp",
			host: "mcp.linear.app",
			transport: "http",
			auth: "oauth",
			headerNames: [],
			oauthClientId: null,
			serverName: null,
			icon: null,
			createdAt: "",
			status: "not_connected",
			connectionId: null,
			enabled: true,
			lastError: null,
			toolsCheckedAt: null,
			lastUsedAt: null,
			tools: [],
		}) as WorkspaceDetail["connectors"][number];

	it("shows a card for each step without a progress counter, acts on them, and says what each step added", async () => {
		const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
		const wrapper = steps(detail());
		await nextTick();
		expect(wrapper.find("[data-slot=workspace-setup-progress]").exists()).toBe(false);
		expect(wrapper.find("[data-slot=workspace-setup-count]").exists()).toBe(false);
		const cards = () => wrapper.findAll("[data-slot=workspace-setup-step]");
		expect(cards().length).toBe(4);
		for (const card of cards()) await card.get("button").trigger("click");
		expect(wrapper.emitted("instructions")).toHaveLength(1);
		expect(wrapper.emitted("connectors")).toHaveLength(1);
		expect(wrapper.emitted("share")).toHaveLength(1);
		expect(click).toHaveBeenCalled();

		await wrapper.setProps({ workspace: detail({ instructions: "Be brief" }) });
		await nextTick();
		expect(wrapper.get("[role=status]").text()).toBe("Instructions added.");
		// Share open: what it did is said once it closes.
		workspaceDialog.open = true;
		await wrapper.setProps({ workspace: detail({ instructions: "Be brief", orgAccess: "ask" }) });
		await nextTick();
		expect(wrapper.get("[role=status]").text()).toBe("Instructions added.");
		workspaceDialog.open = false;
		await nextTick();
		expect(wrapper.get("[role=status]").text()).toBe("Shared with everyone in the organisation.");

		await wrapper.setProps({ workspace: detail({ instructions: "Be brief", orgAccess: "ask", connectors: [connector()] }) });
		await nextTick();
		expect(wrapper.get("[role=status]").text()).toBe("Connector added.");
		click.mockRestore();
		wrapper.unmount();
	});

	it("uploads picked and dropped files, keeps refusals in view, and says when the workspace is set up", async () => {
		mocks.uploadDocument.mockResolvedValueOnce(doc("a")).mockRejectedValueOnce(new Error("Too big"));
		const wrapper = steps(detail({ instructions: "x", connectors: [connector()], memberCount: 1 }));
		await nextTick();
		const picker = wrapper.get<HTMLInputElement>("[data-slot=document-picker]");
		Object.defineProperty(picker.element, "files", { configurable: true, value: [new File(["a"], "a.pdf")] });
		await picker.trigger("change");
		await flushPromises();
		expect(wrapper.emitted("documents")?.[0]?.[0]).toEqual([doc("a")]);
		// Cancelled: nothing picked.
		Object.defineProperty(picker.element, "files", { configurable: true, value: [] });
		await picker.trigger("cancel");
		await flushPromises();

		const setup = wrapper.get("[data-slot=workspace-setup]").element;
		setup.dispatchEvent(drag("drop", [new File(["b"], "b.pdf")]));
		await flushPromises();
		expect(wrapper.get("[data-slot=document-upload-errors]").text()).toBe("Too big");
		// The setup asks for the message box when no card can take focus.
		wrapper.findComponent(WorkspaceSetup).vm.$emit("askNext");
		expect(wrapper.emitted("finished")).toHaveLength(1);

		await wrapper.setProps({ workspace: detail({ instructions: "x", connectors: [connector()], memberCount: 1, documents: [doc("a")] }) });
		await flushPromises();
		expect(wrapper.get("[role=status]").text()).toBe("Sources added. Workspace set up.");
		const handle = wrapper.vm as unknown as { upload: (files: File[]) => Promise<void> };
		await handle.upload([]);
		wrapper.unmount();
	});

	/** Real transitions, so a card's leave hooks run; with no CSS durations they end on the next frames. */
	const TRANSITIONS = { global: { stubs: { transition: false, "transition-group": false } } };
	const frames = () => new Promise((resolve) => setTimeout(resolve, 60));

	it("moves focus to the message box once the last card leaves, after Share closes", async () => {
		const wrapper = mount(WorkspaceOnboarding, {
			props: { workspace: detail({ instructions: "x", documents: [doc("a")], connectors: [connector()] }) },
			attachTo: document.body,
			...TRANSITIONS,
		});
		await nextTick();
		wrapper.get<HTMLButtonElement>("[data-step=people] button").element.focus();
		workspaceDialog.open = true;
		await wrapper.setProps({ workspace: detail({ instructions: "x", documents: [doc("a")], connectors: [connector()], memberCount: 1 }) });
		await frames();
		await flushPromises();
		expect(wrapper.emitted("finished")).toBeUndefined();
		workspaceDialog.open = false;
		await nextTick();
		expect(wrapper.emitted("finished")).toHaveLength(1);
		wrapper.unmount();
	});

	it("moves focus to the next card when one leaves, and asks for the message box when none can take it", async () => {
		const upload = vi.fn<(files: File[]) => Promise<void>>().mockResolvedValue(undefined);
		const all = [setupStep("instructions"), setupStep("documents"), setupStep("people")];
		const wrapper = mount(WorkspaceSetup, { props: { steps: all, uploading: 0, upload }, attachTo: document.body, ...TRANSITIONS });
		await nextTick();
		wrapper.get<HTMLButtonElement>("[data-step=instructions] button").element.focus();
		await wrapper.setProps({ steps: [setupStep("instructions", true), setupStep("documents"), setupStep("people")] });
		await frames();
		await flushPromises();
		expect(document.activeElement?.closest("[data-step]")?.getAttribute("data-step")).toBe("documents");

		wrapper.unmount();

		// The last card leaves: no card can take focus.
		const last = mount(WorkspaceSetup, {
			props: { steps: [setupStep("instructions", true), setupStep("documents", true), setupStep("people")], uploading: 0, upload },
			attachTo: document.body,
			...TRANSITIONS,
		});
		await nextTick();
		last.get<HTMLButtonElement>("[data-step=people] button").element.focus();
		await last.setProps({ steps: [setupStep("instructions", true), setupStep("documents", true), setupStep("people", true)] });
		await frames();
		await flushPromises();
		expect(last.emitted("askNext")).toHaveLength(1);
		last.unmount();
	});

	it("says nothing for someone who can only ask", () => {
		expect(
			steps(detail({ access: "ask" }))
				.find("[data-slot=workspace-setup]")
				.exists(),
		).toBe(false);
	});

	it("draws one step as a row, and the steps as rows in a narrow column", async () => {
		observed = { width: 300, height: 100 };
		const all: SetupStep[] = [setupStep("instructions"), setupStep("documents"), setupStep("people")];
		const upload = vi.fn<(files: File[]) => Promise<void>>().mockResolvedValue(undefined);
		const narrow = mount(WorkspaceSetup, { props: { steps: all, uploading: 0, upload }, attachTo: document.body });
		await nextTick();
		expect(narrow.findAll("[data-layout=row]").length).toBe(3);
		await narrow.get("[data-step=instructions] button").trigger("click");
		expect(narrow.emitted("instructions")).toHaveLength(1);

		// The file picker closed with nothing picked: the Sources step is forgotten.
		const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
		await narrow.get("[data-step=documents] button").trigger("click");
		await narrow.get("[data-slot=document-picker]").trigger("cancel");
		await flushPromises();
		expect(upload).not.toHaveBeenCalled();
		click.mockRestore();

		// Focus on a step's button moves to the same step's new button when the layout changes.
		narrow.get<HTMLButtonElement>("[data-step=documents] button").element.focus();
		await narrow.setProps({ steps: [setupStep("instructions", true), setupStep("documents"), setupStep("people", true)] });
		await flushPromises();
		expect((narrow.vm as unknown as { holdsFocus: () => boolean }).holdsFocus()).toBe(true);

		// Files dragged over the page: the Sources step takes them, and says so while its files go up.
		await narrow.setProps({ dragging: true, uploading: 1, steps: [setupStep("instructions", true), setupStep("documents", true), setupStep("people", true)] });
		expect(narrow.text()).toContain("Uploading…");
		narrow.unmount();

		observed = { width: 900, height: 0 };
		const wide = mount(WorkspaceSetup, { props: { steps: all, uploading: 0, upload } });
		await nextTick();
		expect(wide.findAll("[data-layout=card]").length).toBe(3);
		expect((wide.vm as unknown as { holdsFocus: () => boolean }).holdsFocus()).toBe(false);
	});

	it("forgets the step acted on when its dialog closes with the step still to do", async () => {
		const upload = vi.fn<(files: File[]) => Promise<void>>().mockResolvedValue(undefined);
		const wrapper = mount(WorkspaceSetup, { props: { steps: [setupStep("instructions"), setupStep("people")], uploading: 0, upload } });
		await nextTick();
		workspaceDialog.open = true;
		await wrapper.get("[data-step=instructions] button").trigger("click");
		expect((wrapper.vm as unknown as { holdsFocus: () => boolean }).holdsFocus()).toBe(true);
		workspaceDialog.open = false;
		await flushPromises();
		expect((wrapper.vm as unknown as { holdsFocus: () => boolean }).holdsFocus()).toBe(false);
	});
});

describe("WorkspaceRows", () => {
	const summary = (id: string, pinned = false) =>
		({ id, slug: `s-${id}`, name: `Space ${id}`, access: "owner", orgAccess: "none", memberCount: 0, teamCount: 0, pinned }) as unknown as WorkspaceSummary;

	afterEach(() => {
		workspaces.value = [];
		workspacesLoaded.value = false;
		introHidden.value = false;
	});

	it("lists the workspaces with Pin and Unpin, prefetches one, and opens it", async () => {
		mocks.pinWorkspace.mockResolvedValue(undefined);
		workspacesLoaded.value = true;
		workspaces.value = [summary("a", true), summary("b")];
		const wrapper = mount(WorkspaceRows, { props: { highlight: true } });
		await wrapper.get("[data-option=Unpin]").trigger("click");
		await wrapper.get("[data-option=Pin]").trigger("click");
		expect(mocks.pinWorkspace.mock.calls).toEqual([
			["a", false],
			["b", true],
		]);
		const row = wrapper.findAll("[data-stub=SidebarItem]")[0];
		await row?.trigger("pointerenter");
		expect(mocks.prefetchWorkspace).toHaveBeenCalled();
		expect(mocks.prefetchWorkspaceChats).toHaveBeenCalledWith("a");
		await row?.trigger("click");
		expect(wrapper.emitted("select")).toEqual([["s-a"]]);
		await wrapper.findAll("[data-stub=Button]")[0]?.trigger("click");
		expect(wrapper.emitted("create")).toHaveLength(1);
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
			localStorage.clear();
			foldedWorkspaces.value = new Set();
		});

		it("show under their workspace, unfolded, and open full width", async () => {
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			expect(titles(wrapper.findAll("[data-slot=workspace-tree-dashboard]"))).toEqual(["Sales", "Stock"]);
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

		it("don't show when Dashboards are off", () => {
			me.value = { user: { id: "u1" }, credits: { remaining: 5 }, dashboards: { enabled: false, embedOrigin: null } } as unknown as Me;
			const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
			expect(wrapper.find("[data-slot=workspace-tree]").exists()).toBe(false);
			expect(wrapper.find("[data-slot=workspace-tree-toggle]").exists()).toBe(false);
			expect(wrapper.text()).toContain("Space a");
		});
	});

	it("shows the intro with no workspace, and New workspace once it is hidden", async () => {
		workspacesLoaded.value = true;
		const wrapper = mount(WorkspaceRows, { props: { highlight: false } });
		await wrapper.get("[data-slot=workspace-intro-create]").trigger("click");
		expect(wrapper.emitted("create")).toHaveLength(1);
		await wrapper.get("[aria-label=Hide]").trigger("click");
		expect(introHidden.value).toBe(true);
		await wrapper.get("[data-slot=workspace-new]").trigger("click");
		expect(wrapper.emitted("create")).toHaveLength(2);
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
