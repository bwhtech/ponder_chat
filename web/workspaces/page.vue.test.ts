// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { ApiError } from "../api";
import type { ThreadSummary } from "../threads";
import type { WorkspaceDocument } from "./documents";
import type { WorkspaceDetail, WorkspaceSummary } from "./store";

// frappe-ui ships its TypeScript sources, which the test runner cannot load; the page's sections have their own
// tests, so here they are stand-ins that send the page's events and take its uploads.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, disabled: Boolean },
		emits: ["click", "focus"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button", disabled: props.disabled, onClick: () => emit("click"), onFocus: () => emit("focus") }, props.label),
	});
	type Option = { label: string; onClick: () => void };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => Option[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.default?.(),
					...props.options.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const plain = (name: string) => vue.defineComponent({ name, setup: () => () => vue.h("div", { "data-stub": name }) });
	/** A section: a button for each event it sends, and an `upload` (or `focus`) for the page to call. */
	const section = (name: string, events: string[], payloads: Record<string, unknown> = {}) =>
		vue.defineComponent({
			name,
			inheritAttrs: false,
			emits: events,
			setup: (_, { emit, expose, attrs }) => {
				const upload = vi.fn<(files: File[]) => Promise<void>>().mockResolvedValue(undefined);
				const focus = vi.fn<() => void>();
				const authenticateConnector = vi.fn<(connector: unknown) => void>();
				expose({ upload, focus, authenticateConnector });
				return () =>
					vue.h(
						"div",
						{ "data-stub": name, "data-attrs": JSON.stringify(attrs, (key, value: unknown) => (typeof value === "function" ? undefined : value)) },
						events.map((event) => vue.h("button", { type: "button", [`data-${event}`]: "", onClick: () => emit(event, payloads[event]) })),
					);
			},
		});
	return { Button, Dropdown, plain, section };
});

const mocks = vi.hoisted(() => ({
	openingWorkspace: vi.fn<(key: string) => Promise<WorkspaceDetail>>(),
	fetchWorkspace: vi.fn<(id: string) => Promise<WorkspaceDetail>>(),
	updateWorkspace: vi.fn<(id: string, changes: { name?: string }) => Promise<WorkspaceDetail>>(),
	deleteWorkspace: vi.fn<(id: string) => Promise<void>>(),
	loadWorkspaces: vi.fn<() => Promise<void>>(),
	takeMadeWorkspace: vi.fn<(slug: string) => WorkspaceDetail | undefined>(),
	workspaceByKey: vi.fn<(key: string) => WorkspaceSummary | undefined>(),
	replaceWorkspaceKey: vi.fn<(opened: string, slug: string) => void>(),
	refreshThreads: vi.fn<() => Promise<void>>(),
	danger: vi.fn<(args: { message: string; onConfirm: () => Promise<void> }) => void>(),
	toastError: vi.fn<(message: string) => void>(),
	toastSuccess: vi.fn<(message: string) => void>(),
	openWorkspaceDialog:
		vi.fn<
			(request: {
				kind: string;
				workspaceId?: string;
				onSaved: (value: unknown) => void;
				onAuthenticateNow?: (connector: unknown) => void;
				onGone?: () => void;
				quiet?: boolean;
			}) => void
		>(),
}));

const threads = await vi.hoisted(async () => {
	const { ref } = await import("vue");
	return { chats: ref<ThreadSummary[]>([]), loaded: ref(false) };
});

vi.mock("frappe-ui", () => ({
	Popover: stubs.plain("Popover"),
	BottomSheet: stubs.plain("BottomSheet"),
	Button: stubs.Button,
	Dropdown: stubs.Dropdown,
	Skeleton: stubs.plain("Skeleton"),
}));
vi.mock("./WorkspaceAbout.vue", () => ({ default: stubs.section("WorkspaceAbout", ["instructions", "documents"], { documents: [] }) }));
vi.mock("./WorkspaceChats.vue", () => ({ default: stubs.section("WorkspaceChats", ["open"], { open: "chat-1" }) }));
vi.mock("./WorkspaceComposer.vue", () => ({ default: stubs.section("WorkspaceComposer", ["ask"], { ask: { text: "Hi" } }) }));
vi.mock("./WorkspaceOnboarding.vue", () => ({
	default: stubs.section("WorkspaceOnboarding", ["instructions", "connectors", "share", "documents", "finished"], { documents: [] }),
}));
vi.mock("./WorkspaceSkeleton.vue", () => ({ default: stubs.plain("WorkspaceSkeleton") }));
vi.mock("../threads", () => ({
	useThreads: () => ({ refresh: () => mocks.refreshThreads() }),
	useWorkspaceThreads: () => ({ chats: threads.chats, loaded: threads.loaded }),
}));
vi.mock("../dialogs", () => ({ dialog: { danger: mocks.danger } }));
vi.mock("../toasts", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
vi.mock("./dialogs", async (importOriginal) => ({
	...(await importOriginal<typeof import("./dialogs")>()),
	openWorkspaceDialog: mocks.openWorkspaceDialog,
}));
vi.mock("./store", async (importOriginal) => ({
	...(await importOriginal<typeof import("./store")>()),
	openingWorkspace: (key: string) => mocks.openingWorkspace(key),
	fetchWorkspace: (id: string) => mocks.fetchWorkspace(id),
	updateWorkspace: (id: string, changes: { name?: string }) => mocks.updateWorkspace(id, changes),
	deleteWorkspace: (id: string) => mocks.deleteWorkspace(id),
	loadWorkspaces: () => mocks.loadWorkspaces(),
	takeMadeWorkspace: (slug: string) => mocks.takeMadeWorkspace(slug),
	workspaceByKey: (key: string) => mocks.workspaceByKey(key),
	replaceWorkspaceKey: (opened: string, slug: string) => mocks.replaceWorkspaceKey(opened, slug),
}));

import { me, type Me } from "../account";
import { forgetWorkspace, peekWorkspace, writeWorkspace } from "./cache";
import WorkspaceAbout from "./WorkspaceAbout.vue";
import WorkspaceHeading from "./WorkspaceHeading.vue";
import WorkspaceOnboarding from "./WorkspaceOnboarding.vue";
import WorkspacePage from "./WorkspacePage.vue";
import WorkspaceTitle from "./WorkspaceTitle.vue";

let counter = 0;

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
	return {
		id: "w1",
		slug: "research",
		name: "Research",
		icon: null,
		access: "owner",
		orgAccess: "none",
		memberCount: 0,
		teamCount: 0,
		canShare: true,
		instructions: "",
		documents: [],
		connectors: [],
		owner: { id: "u1", name: "Ada", email: "ada@example.com" },
		...overrides,
	} as unknown as WorkspaceDetail;
}

const doc = (status: WorkspaceDocument["status"], progress: WorkspaceDocument["progress"] = null): WorkspaceDocument => ({
	id: `d${++counter}`,
	name: "a.pdf",
	mediaType: "application/pdf",
	size: 1,
	status,
	error: null,
	createdAt: "2026-12-01T00:00:00Z",
	pages: null,
	progress,
});

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** The message box's row: measured once as it is watched. */
type Measured = (entries: { borderBoxSize: { blockSize: number }[]; contentRect: { height: number } }[]) => void;
class Observer {
	constructor(private readonly measured: Measured) {}
	observe() {
		this.measured([{ borderBoxSize: [], contentRect: { height: 80.4 } }]);
		this.measured([]);
	}
	unobserve() {}
	disconnect() {}
}

let unmounts: (() => void)[] = [];
function page(key = "research") {
	const wrapper = mount(WorkspacePage, { props: { slugOrId: key } });
	unmounts.push(() => wrapper.unmount());
	return wrapper;
}

function drag(type: string, files: File[] = [], types = ["Files"]) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const dataTransfer = { types, files, dropEffect: "" };
	Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
	return { event, dataTransfer };
}

beforeEach(() => {
	counter = 0;
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.loadWorkspaces.mockResolvedValue(undefined);
	mocks.refreshThreads.mockResolvedValue(undefined);
	threads.chats.value = [];
	threads.loaded.value = true;
	vi.stubGlobal("ResizeObserver", Observer);
	vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
	forgetWorkspace("w1");
	forgetWorkspace("w2");
});

afterEach(() => {
	for (const unmount of unmounts) unmount();
	unmounts = [];
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("WorkspacePage", () => {
	it("loads the workspace, greets with the setup the first time, and replaces an older link's key", async () => {
		vi.useFakeTimers();
		const answer = deferred<WorkspaceDetail>();
		mocks.openingWorkspace.mockReturnValue(answer.promise);
		const wrapper = page("w1");
		expect(wrapper.find("[data-slot=workspace-view]").exists()).toBe(true);
		vi.advanceTimersByTime(200);
		await nextTick();
		expect(wrapper.find("[data-stub=WorkspaceSkeleton]").exists()).toBe(true);
		answer.resolve(detail());
		await flushPromises();
		expect(mocks.replaceWorkspaceKey).toHaveBeenCalledWith("w1", "research");
		expect(wrapper.find("[data-greet]").exists()).toBe(true);
		vi.advanceTimersByTime(600);
		await nextTick();
		expect(wrapper.find("[data-greet]").exists()).toBe(false);
		expect(peekWorkspace("research")?.id).toBe("w1");

		// The slug of the workspace shown: nothing to load.
		await wrapper.setProps({ slugOrId: "research" });
		expect(mocks.openingWorkspace).toHaveBeenCalledTimes(1);
	});

	it("says a workspace is not found, or could not load, and tries again", async () => {
		mocks.openingWorkspace.mockRejectedValueOnce(new ApiError("Not found", 404)).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(detail());
		const missing = page();
		await flushPromises();
		expect(missing.text()).toContain("No workspace here");
		expect(mocks.loadWorkspaces).toHaveBeenCalled();
		await missing.get("[data-stub=Button]").trigger("click");
		expect(missing.emitted("newChat")).toHaveLength(1);

		const failed = page("other");
		await flushPromises();
		expect(failed.text()).toContain("Offline");
		await failed.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(failed.find("[data-stub=WorkspaceAbout]").exists()).toBe(true);
	});

	it("shows a copy from memory at once, keeps it when offline, and drops an answer for a workspace no longer open", async () => {
		writeWorkspace(detail({ name: "Cached" }));
		const slow = deferred<WorkspaceDetail>();
		mocks.openingWorkspace
			.mockReturnValueOnce(slow.promise)
			.mockRejectedValueOnce(new Error("Offline"))
			.mockResolvedValueOnce(detail({ id: "w2", slug: "plans", name: "Plans" }));
		const wrapper = page();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Cached");
		await wrapper.setProps({ slugOrId: "research-again" });
		await flushPromises();
		// Offline with no copy for that key: it says so; the first answer is dropped.
		slow.resolve(detail({ name: "Stale" }));
		await flushPromises();
		expect(wrapper.text()).not.toContain("Stale");

		const late = deferred<WorkspaceDetail>();
		mocks.openingWorkspace
			.mockReset()
			.mockReturnValueOnce(late.promise)
			.mockResolvedValueOnce(detail({ id: "w2", slug: "plans", name: "Plans" }));
		await wrapper.setProps({ slugOrId: "slow" });
		await wrapper.setProps({ slugOrId: "plans" });
		late.reject(new Error("late failure"));
		await flushPromises();
		expect(wrapper.text()).not.toContain("late failure");

		// The same answer as the copy shown draws nothing new.
		mocks.openingWorkspace.mockResolvedValueOnce(detail({ name: "Cached" }));
		await wrapper.setProps({ slugOrId: "research" });
		await flushPromises();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Cached");
	});

	it("shows the chats while waiting for nothing, and opens one", async () => {
		threads.chats.value = [{ id: "chat-1", title: "Hello" } as unknown as ThreadSummary];
		mocks.openingWorkspace.mockResolvedValue(detail({ instructions: "Be brief" }));
		const wrapper = page();
		await flushPromises();
		await wrapper.get("[data-stub=WorkspaceChats] [data-open]").trigger("click");
		expect(wrapper.emitted("openChat")).toEqual([["chat-1"]]);
		await wrapper.get("[data-stub=WorkspaceComposer] [data-ask]").trigger("click");
		expect(wrapper.emitted("ask")).toHaveLength(1);
	});

	it("shows a workspace made in this tab at once, before its chats are known", async () => {
		threads.loaded.value = false;
		mocks.takeMadeWorkspace.mockReturnValue(detail());
		mocks.openingWorkspace.mockResolvedValue(detail({ name: "Saved" }));
		const wrapper = page();
		expect(wrapper.find("[data-stub=WorkspaceOnboarding]").exists()).toBe(true);
		await flushPromises();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Saved");
		await wrapper.get("[data-stub=WorkspaceOnboarding] [data-finished]").trigger("click");
	});

	it("renames, and brings the old name back when saving fails", async () => {
		mocks.openingWorkspace.mockResolvedValue(detail());
		mocks.updateWorkspace.mockResolvedValueOnce(detail({ name: "Plans" })).mockRejectedValueOnce(new Error("Name taken"));
		const wrapper = page();
		await flushPromises();
		const title = wrapper.getComponent(WorkspaceTitle);
		title.vm.$emit("rename", "Plans");
		await flushPromises();
		expect(mocks.updateWorkspace).toHaveBeenCalledWith("w1", { name: "Plans" });
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Plans");
		title.vm.$emit("rename", "Taken");
		await nextTick();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Taken");
		await flushPromises();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Plans");
		expect(mocks.toastError).toHaveBeenCalledWith("Name taken");
	});

	it("opens Instructions and Share, follows what they save, and leaves when the person left", async () => {
		mocks.openingWorkspace.mockResolvedValue(detail());
		const wrapper = page();
		await flushPromises();
		await wrapper.get("[data-stub=WorkspaceOnboarding] [data-instructions]").trigger("click");
		const instructions = mocks.openWorkspaceDialog.mock.calls[0]?.[0];
		expect(instructions).toMatchObject({ kind: "instructions", quiet: true });
		instructions?.onSaved(detail({ instructions: "Be brief" }));
		await wrapper.get("[data-stub=WorkspaceAbout] [data-instructions]").trigger("click");
		expect(mocks.openWorkspaceDialog.mock.calls[1]?.[0]).toMatchObject({ kind: "instructions", quiet: false });

		await wrapper.get("[data-stub=WorkspaceOnboarding] [data-share]").trigger("click");
		const share = mocks.openWorkspaceDialog.mock.calls[2]?.[0];
		share?.onSaved(detail({ memberCount: 1 }));
		await nextTick();

		await wrapper.get("[data-stub=WorkspaceOnboarding] [data-connectors]").trigger("click");
		const connectorDialog = mocks.openWorkspaceDialog.mock.calls[3]?.[0];
		expect(connectorDialog).toMatchObject({ kind: "connector", workspaceId: "w1" });
		const addedConnector = { id: "wc-1", name: "Linear" };
		connectorDialog?.onSaved(addedConnector);
		await nextTick();
		connectorDialog?.onAuthenticateNow?.(addedConnector);
		const aboutVm = wrapper.findComponent(WorkspaceAbout).vm as unknown as { authenticateConnector: ReturnType<typeof vi.fn> };
		expect(aboutVm.authenticateConnector).toHaveBeenCalledWith(addedConnector);

		mocks.openingWorkspace.mockRejectedValueOnce(new ApiError("Gone", 403));
		share?.onGone?.();
		await flushPromises();
		expect(wrapper.text()).toContain("No workspace here");

		share?.onSaved(detail({ access: "none" }));
		expect(mocks.toastSuccess).toHaveBeenCalledWith("You left “Research”");
		expect(wrapper.emitted("deleted")).toHaveLength(1);
	});

	it("deletes the workspace once confirmed", async () => {
		mocks.openingWorkspace.mockResolvedValue(detail());
		mocks.deleteWorkspace.mockResolvedValue(undefined);
		const wrapper = page();
		await flushPromises();
		await wrapper.get("[data-option=Delete]").trigger("click");
		expect(mocks.danger.mock.calls[0]?.[0].message).toContain("“Research”");
		await mocks.danger.mock.calls[0]?.[0].onConfirm();
		expect(mocks.deleteWorkspace).toHaveBeenCalledWith("w1");
		expect(mocks.refreshThreads).toHaveBeenCalled();
		expect(wrapper.emitted("deleted")).toHaveLength(1);
	});

	it("polls while a document is Indexing, faster while it counts, and stops once none is", async () => {
		vi.useFakeTimers();
		mocks.openingWorkspace.mockResolvedValue(detail({ documents: [doc("reading", { fraction: 0.2, stage: null })] }));
		mocks.fetchWorkspace
			.mockResolvedValueOnce(detail({ documents: [doc("reading", { fraction: 0.4, stage: null })] }))
			.mockResolvedValueOnce(detail({ documents: [doc("reading")] }))
			.mockRejectedValueOnce(new Error("Offline"))
			.mockResolvedValueOnce(detail({ documents: [doc("ready")] }));
		const wrapper = page();
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(2000);
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(3000);
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(4500);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(4);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(4);

		// A new Indexing document from the sections starts the polls again.
		mocks.fetchWorkspace.mockResolvedValue(detail({ documents: [doc("ready")] }));
		wrapper.findComponent(WorkspaceAbout).vm.$emit("documents", [doc("reading")]);
		await vi.advanceTimersByTimeAsync(2000);
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(5);
	});

	it("stops polling and says not found when a poll finds the workspace gone", async () => {
		vi.useFakeTimers();
		mocks.openingWorkspace.mockResolvedValue(detail({ documents: [doc("reading")] }));
		mocks.fetchWorkspace.mockRejectedValue(new ApiError("Gone", 404));
		const wrapper = page();
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(2000);
		expect(wrapper.text()).toContain("No workspace here");
	});

	it("drops a load answer that is older than a change made on the page, and reads again", async () => {
		const slow = deferred<WorkspaceDetail>();
		writeWorkspace(detail());
		mocks.openingWorkspace.mockReturnValueOnce(slow.promise);
		mocks.fetchWorkspace.mockResolvedValue(detail({ documents: [doc("ready")] }));
		const wrapper = page();
		await flushPromises();
		wrapper.findComponent(WorkspaceAbout).vm.$emit("documents", [doc("ready")]);
		slow.resolve(detail());
		await flushPromises();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await flushPromises();
		expect(mocks.fetchWorkspace).toHaveBeenCalled();
	});

	it("reads again when back online or on the tab, and leaves the copy when the read fails", async () => {
		mocks.openingWorkspace.mockResolvedValue(detail());
		mocks.fetchWorkspace
			.mockResolvedValueOnce(detail({ name: "Fresh" }))
			.mockRejectedValueOnce(new Error("Offline"))
			.mockRejectedValueOnce(new ApiError("Gone", 404));
		const wrapper = page();
		await flushPromises();
		window.dispatchEvent(new Event("online"));
		await flushPromises();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Fresh");
		document.dispatchEvent(new Event("visibilitychange"));
		await flushPromises();
		expect(wrapper.findComponent(WorkspaceHeading).props("workspace").name).toBe("Fresh");
		document.dispatchEvent(new Event("visibilitychange"));
		await flushPromises();
		expect(wrapper.text()).toContain("No workspace here");
		// Not found: nothing to read again.
		window.dispatchEvent(new Event("online"));
		await flushPromises();
		expect(mocks.fetchWorkspace).toHaveBeenCalledTimes(3);
	});

	it("uploads files dropped on the page to the setup or the sections, and refuses them otherwise", async () => {
		mocks.openingWorkspace.mockResolvedValue(detail());
		const wrapper = page();
		const view = () => wrapper.get("[data-slot=workspace-view]").element;
		const file = new File(["a"], "a.pdf");

		// Still loading: refused.
		const early = drag("dragover");
		view().dispatchEvent(early.event);
		expect(early.dataTransfer.dropEffect).toBe("none");
		await flushPromises();

		view().dispatchEvent(drag("dragenter").event);
		view().dispatchEvent(drag("dragenter", [], ["text/plain"]).event);
		await nextTick();
		expect(wrapper.get("[data-stub=WorkspaceOnboarding]").attributes("data-attrs")).toContain('"dragging":true');
		const over = drag("dragover");
		view().dispatchEvent(over.event);
		expect(over.dataTransfer.dropEffect).toBe("copy");
		view().dispatchEvent(drag("dragover", [], ["text/plain"]).event);
		const handled = drag("dragover");
		handled.event.preventDefault();
		view().dispatchEvent(handled.event);
		// Over the message box, the box takes them.
		const overBox = drag("dragover");
		wrapper.get("[data-slot=workspace-dock]").element.dispatchEvent(overBox.event);
		await nextTick();
		expect(wrapper.get("[data-stub=WorkspaceOnboarding]").attributes("data-attrs")).toContain('"dragging":false');
		view().dispatchEvent(drag("dragleave").event);
		view().dispatchEvent(drag("dragleave", [], ["text/plain"]).event);

		const onboarding = wrapper.findComponent(WorkspaceOnboarding).vm as unknown as { upload: ReturnType<typeof vi.fn> };
		view().dispatchEvent(drag("drop", [file]).event);
		expect(onboarding.upload).toHaveBeenCalledWith([file]);
		view().dispatchEvent(drag("drop", []).event);
		view().dispatchEvent(drag("drop", [file], ["text/plain"]).event);
		const taken = drag("drop", [file]);
		taken.event.preventDefault();
		view().dispatchEvent(taken.event);
		expect(onboarding.upload).toHaveBeenCalledTimes(1);

		threads.chats.value = [{ id: "chat-1" } as unknown as ThreadSummary];
		await nextTick();
		const about = wrapper.findComponent(WorkspaceAbout).vm as unknown as { upload: ReturnType<typeof vi.fn> };
		view().dispatchEvent(drag("drop", [file]).event);
		expect(about.upload).toHaveBeenCalledWith([file]);
	});

	it("draws the header from the sidebar's row while it loads, and a skeleton without one", async () => {
		mocks.openingWorkspace.mockReturnValue(new Promise(() => undefined));
		mocks.workspaceByKey.mockReturnValue({ ...detail(), pinned: false });
		const withRow = page();
		expect(withRow.findComponent(WorkspaceHeading).exists()).toBe(true);
		mocks.workspaceByKey.mockReturnValue(undefined);
		const without = page("unknown");
		expect(without.find("[data-stub=Skeleton]").exists()).toBe(true);
	});
});

describe("WorkspaceHeading", () => {
	type Listener = () => void;

	it("shares, renames from the menu once focus is back on ⋯, and deletes", async () => {
		vi.useFakeTimers();
		let wide = false;
		const listeners = new Set<Listener>();
		vi.stubGlobal("matchMedia", () => ({
			get matches() {
				return wide;
			},
			addEventListener: (_: string, listener: Listener) => listeners.add(listener),
			removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
		}));
		const wrapper = mount(WorkspaceHeading, { props: { workspace: detail(), ready: true }, attachTo: document.body });
		await wrapper.get("[data-option=Share]").trigger("click");
		expect(wrapper.emitted("share")).toHaveLength(1);
		wide = true;
		for (const listener of listeners) listener();
		await nextTick();
		expect(wrapper.find("[data-option=Share]").exists()).toBe(false);
		await wrapper
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Share")
			?.trigger("click");
		expect(wrapper.emitted("share")).toHaveLength(2);

		const menu = wrapper.findAll("[data-stub=Button]").find((button) => button.text() === "");
		// Focus with no rename asked does nothing.
		await menu?.trigger("focus");
		expect(wrapper.find("input").exists()).toBe(false);
		await wrapper.get("[data-option=Rename]").trigger("click");
		await menu?.trigger("focus");
		await flushPromises();
		expect(wrapper.find("input").exists()).toBe(true);
		await wrapper.get("input").setValue("Plans");
		await wrapper.get("input").trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("rename")).toEqual([["Plans"]]);
		await wrapper.get("[data-option=Rename]").trigger("click");
		vi.advanceTimersByTime(1000);
		await menu?.trigger("focus");
		expect(wrapper.find("input").exists()).toBe(false);

		await wrapper.get("[data-option=Delete]").trigger("click");
		expect(wrapper.emitted("delete")).toHaveLength(1);
		wrapper.unmount();
	});

	it("shows no actions to someone who can only ask, and Delete to an admin of an open workspace", () => {
		const asking = mount(WorkspaceHeading, { props: { workspace: detail({ access: "ask" }), ready: true } });
		expect(asking.find("[data-stub=Dropdown]").exists()).toBe(false);
		me.value = { user: { id: "a", role: "admin" } } as unknown as Me;
		const admin = mount(WorkspaceHeading, { props: { workspace: detail({ access: "ask", orgAccess: "ask" }), ready: true } });
		expect(admin.findAll("[data-option]").map((option) => option.text())).toEqual(["Delete"]);
		me.value = undefined;
	});
});
