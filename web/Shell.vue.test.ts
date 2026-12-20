// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { FrappeSite } from "../shared/sites";
import type { Me } from "./account";
import type { ThreadSummary } from "./threads";

type MenuItem = { label: string; onClick?: () => void };

const {
	uiStubs,
	threadState,
	accountState,
	settingsState,
	workspaceState,
	toastMock,
	loadConnectorsMock,
	handOverMock,
	openWorkspaceDialogMock,
	workspaceDialogUsed,
	pendingDialogRef,
	panelItemRef,
	panelInDrawerRef,
	closePanelMock,
	viewInPanelMock,
	afterLoadCallbacks,
	keyboardFrameRef,
	stubComponents,
} = await vi.hoisted(async () => {
	const vue = await import("vue");

	const Button = vue.defineComponent({
		name: "Button",
		props: { variant: String, icon: String },
		emits: ["click"],
		setup:
			(_, { slots, emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", onClick: (event: MouseEvent) => emit("click", event) }, slots.default?.()),
	});
	const Skeleton = vue.defineComponent({
		name: "Skeleton",
		setup:
			(_, { attrs }) =>
			() =>
				vue.h("div", { ...attrs, "data-stub": "skeleton" }),
	});

	const ChatsPanel = vue.defineComponent({
		name: "ChatsPanel",
		props: { sheet: Boolean, name: String, menu: { type: Array as () => MenuItem[], default: () => [] }, highlight: Boolean, highlightWorkspace: Boolean },
		emits: ["select", "newChat", "selectWorkspace", "newWorkspace", "openUsage"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("div", { "data-stub": props.sheet ? "chats-panel-sheet" : "chats-panel-sidebar", "data-name": props.name }, [
					vue.h("button", { "data-act": "select", onClick: () => emit("select", "t2") }),
					vue.h("button", { "data-act": "new-chat", onClick: () => emit("newChat") }),
					vue.h("button", { "data-act": "select-ws", onClick: () => emit("selectWorkspace", "eng") }),
					vue.h("button", { "data-act": "new-ws", onClick: () => emit("newWorkspace") }),
					vue.h("button", { "data-act": "open-usage", onClick: () => emit("openUsage") }),
					...props.menu.map((item) => vue.h("button", { "data-menu": item.label, onClick: () => item.onClick?.() }, item.label)),
				]),
	});

	const ChatView = vue.defineComponent({
		name: "ChatView",
		props: { threadId: String, initialMessages: Array, running: Boolean, failed: Boolean, workspaceId: String },
		emits: ["saved", "refused", "openMemory"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("div", { "data-stub": "chat-view", "data-thread": props.threadId }, [
					vue.h("button", { "data-chat": "saved", onClick: () => emit("saved") }),
					vue.h("button", { "data-chat": "refused", onClick: () => emit("refused") }),
					vue.h("button", { "data-chat": "open-memory", onClick: () => emit("openMemory") }),
				]),
	});

	const WorkspacePage = vue.defineComponent({
		name: "WorkspacePage",
		props: { slugOrId: String },
		emits: ["openChat", "ask", "deleted", "newChat"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("div", { "data-stub": "workspace-page", "data-slug": props.slugOrId }, [
					slots.start?.(),
					slots.end?.(),
					vue.h("button", { "data-ws": "open-chat", onClick: () => emit("openChat", "t9") }),
					vue.h("button", {
						"data-ws": "ask",
						onClick: () => emit("ask", { text: "Hi workspace", files: [], skills: [], web: { web: false, research: false } }),
					}),
					vue.h("button", { "data-ws": "deleted", onClick: () => emit("deleted") }),
					vue.h("button", { "data-ws": "new-chat", onClick: () => emit("newChat") }),
				]),
	});

	const BottomSheet = vue.defineComponent({
		name: "BottomSheet",
		props: { open: Boolean, title: String },
		emits: ["update:open"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("div", { "data-stub": "bottom-sheet", "data-open": String(props.open) }, [
					vue.h("button", { "data-sheet": "close", onClick: () => emit("update:open", false) }),
					slots.default?.(),
				]),
	});

	const Breadcrumbs = vue.defineComponent({
		name: "Breadcrumbs",
		props: { items: { type: Array as () => { label: string; onClick?: () => void }[], default: () => [] } },
		setup: (props) => () =>
			vue.h(
				"div",
				{ "data-stub": "breadcrumbs" },
				props.items.map((item) => vue.h("button", { "data-crumb": item.label, onClick: () => item.onClick?.() }, item.label)),
			),
	});

	const SettingsModal = vue.defineComponent({
		name: "SettingsModal",
		emits: ["openThread"],
		setup:
			(_, { emit }) =>
			() =>
				vue.h("div", { "data-stub": "settings-modal" }, [vue.h("button", { "data-settings": "open-thread", onClick: () => emit("openThread", "t7") })]),
	});

	const simple = (name: string) => vue.defineComponent({ name, props: { label: String, request: Object }, setup: (p) => () => vue.h("div", { "data-stub": name }, p.label ?? "") });

	const settings = vue.reactive({ open: false, tab: "account" as string, schedule: null as string | null });
	const openSettings = vi.fn((tab: string = "account", detail?: string | null) => {
		settings.open = true;
		settings.tab = tab;
		settings.schedule = detail ?? null;
	});

	const current = vue.ref("t1");
	const currentThread = vue.ref<ThreadSummary | undefined>(undefined);
	const currentWorkspace = vue.ref<string | undefined>(undefined);

	const openWorkspaceKey = vue.ref<string | null>(null);
	const openDashboardKey = vue.ref("");
	const openSiteId = vue.ref("");
	const openWorkspace = vue.ref<{ id: string; slug: string; name: string; dashboards: { id: string; slug: string }[] } | null>(null);

	const DashboardPage = vue.defineComponent({
		name: "DashboardPage",
		props: { workspaceKey: String, dashboardKey: String },
		setup: (props) => () => vue.h("div", { "data-stub": "dashboard-page", "data-workspace": props.workspaceKey, "data-dashboard": props.dashboardKey }),
	});

	const SitePage = vue.defineComponent((props: { site?: FrappeSite }) => () => vue.h("div", { "data-stub": "site-page", "data-site": props.site?.name }), { props: ["site"] });

	return {
		uiStubs: { Button, Skeleton },
		threadState: {
			current,
			currentThread,
			currentWorkspace,
			messages: vue.ref([]),
			running: vue.ref(false),
			failed: vue.ref(false),
			loading: vue.ref(false),
			revision: vue.ref(0),
			refresh: vi.fn(() => Promise.resolve()),
			open: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
			resume: vi.fn(() => Promise.resolve()),
			start: vi.fn(() => {
				current.value = "t-new";
			}),
		},
		accountState: {
			me: vue.ref<Me | null | undefined>(null),
			dashboardsFeature: vue.ref({ enabled: false, embedOrigin: null as string | null }),
			sites: vue.ref<FrappeSite[]>([]),
			refreshCredits: vi.fn(() => Promise.resolve()),
			signOut: vi.fn(() => Promise.resolve()),
		},
		settingsState: {
			settings,
			openSettings,
			SETTINGS_TABS: [
				{ value: "account", label: "Account" },
				{ value: "usage", label: "Usage" },
				{ value: "memory", label: "Memory" },
				{ value: "connectors", label: "Connectors" },
				{ value: "schedules", label: "Schedules" },
			],
		},
		workspaceState: {
			openWorkspace,
			openWorkspaceKey,
			showWorkspace: vi.fn((slug: string) => {
				openWorkspaceKey.value = slug;
			}),
			workspaceById: vi.fn<(id?: string) => { id: string; slug: string; name: string } | undefined>(() => undefined),
			workspaceHref: (slug: string) => `/?w=${slug}`,
			workspaceInUrl: () => new URL(location.href).searchParams.get("w"),
			openSiteId,
			siteInUrl: () => new URL(location.href).searchParams.get("site") ?? "",
			showSite: vi.fn(),
			openDashboardKey,
			dashboardInUrl: () => new URL(location.href).searchParams.get("d") ?? "",
			dropDashboardKey: vi.fn(() => {
				openDashboardKey.value = "";
				const url = new URL(location.href);
				url.searchParams.delete("d");
				history.replaceState(null, "", url);
			}),
			showDashboard: vi.fn((workspace: string, dashboard: string) => {
				openWorkspaceKey.value = workspace;
				openDashboardKey.value = dashboard;
			}),
		},
		toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
		loadConnectorsMock: vi.fn(() => Promise.resolve()),
		handOverMock: vi.fn(),
		openWorkspaceDialogMock: vi.fn(),
		workspaceDialogUsed: vue.ref(false),
		pendingDialogRef: vue.shallowRef<{ kind: string; args: Record<string, unknown> } | null>(null),
		panelItemRef: vue.shallowRef<{ key: string } | null>(null),
		panelInDrawerRef: vue.ref(false),
		closePanelMock: vi.fn(() => {
			panelItemRef.value = null;
		}),
		viewInPanelMock: vi.fn(),
		afterLoadCallbacks: [] as (() => void)[],
		keyboardFrameRef: vue.ref<{ height: number; top: number } | null>(null),
		stubComponents: {
			ChatsPanel,
			ChatView,
			WorkspacePage,
			DashboardPage,
			SitePage,
			BottomSheet,
			Breadcrumbs,
			SettingsModal,
			SidePanel: simple("SidePanel"),
			WorkspaceDialogs: simple("WorkspaceDialogs"),
			CreditRequestWatch: simple("CreditRequestWatch"),
			PageOpening: simple("PageOpening"),
			DialogPlaceholder: simple("DialogPlaceholder"),
			SettingsPlaceholder: simple("SettingsPlaceholder"),
			PanelPlaceholder: simple("PanelPlaceholder"),
			WorkspaceDialogPlaceholder: simple("WorkspaceDialogPlaceholder"),
			WorkspacePlaceholder: simple("WorkspacePlaceholder"),
			SidebarPlaceholder: simple("SidebarPlaceholder"),
			ThreadSkeleton: simple("ThreadSkeleton"),
		},
	};
});

vi.mock("frappe-ui", () => uiStubs);
vi.mock("frappe-ui-ai-elements", () => ({ provideFileViewer: vi.fn() }));
vi.mock("./toasts", () => ({ toast: toastMock }));
vi.mock("./account", () => accountState);
vi.mock("./threads", () => ({ useThreads: () => threadState }));
vi.mock("./settings/state", () => settingsState);
vi.mock("./dialogs", () => ({ pendingDialog: pendingDialogRef }));
vi.mock("./keyboard", () => ({ useKeyboardFrame: () => keyboardFrameRef }));
vi.mock("./preload", () => ({
	afterLoad: (fn: () => void) => {
		afterLoadCallbacks.push(fn);
	},
	prefetchChat: vi.fn(),
}));
vi.mock("./side-panel/panel", () => ({
	closePanel: closePanelMock,
	panelItem: panelItemRef,
	panelInDrawer: panelInDrawerRef,
	viewInPanel: viewInPanelMock,
}));
vi.mock("./theme-menu", () => ({
	useThemeMenu: () => () => ({ label: "Theme", onClick: () => {} }),
}));
vi.mock("./workspaces/dialogs", () => ({
	openWorkspaceDialog: openWorkspaceDialogMock,
	workspaceDialogUsed,
}));
vi.mock("./workspaces/first-message", () => ({ handOver: handOverMock }));
vi.mock("./workspaces/store", () => workspaceState);
vi.mock("./ChatView.vue", () => ({ __esModule: true, default: stubComponents.ChatView }));
vi.mock("./ChatsPanel.vue", () => ({ __esModule: true, default: stubComponents.ChatsPanel }));
vi.mock("./ThreadSkeleton.vue", () => ({ __esModule: true, default: stubComponents.ThreadSkeleton }));
vi.mock("./SidebarPlaceholder.vue", () => ({ __esModule: true, default: stubComponents.SidebarPlaceholder }));
vi.mock("./workspaces/WorkspacePlaceholder.vue", () => ({ __esModule: true, default: stubComponents.WorkspacePlaceholder }));
vi.mock("./workspaces/WorkspacePage.vue", () => ({ __esModule: true, default: stubComponents.WorkspacePage }));
vi.mock("./workspaces/DashboardPage.vue", () => ({ __esModule: true, default: stubComponents.DashboardPage }));
vi.mock("./sites/SitePage.vue", () => ({ __esModule: true, default: stubComponents.SitePage }));
vi.mock("./workspaces/WorkspaceDialogs.vue", () => ({ __esModule: true, default: stubComponents.WorkspaceDialogs }));
vi.mock("./settings/SettingsModal.vue", () => ({ __esModule: true, default: stubComponents.SettingsModal }));
vi.mock("./side-panel/SidePanel.vue", () => ({ __esModule: true, default: stubComponents.SidePanel }));
vi.mock("./CreditRequestWatch.vue", () => ({ __esModule: true, default: stubComponents.CreditRequestWatch }));
vi.mock("./bottom-sheet", () => ({ BottomSheet: stubComponents.BottomSheet }));
vi.mock("./breadcrumbs", () => ({ Breadcrumbs: stubComponents.Breadcrumbs }));
vi.mock("./connectors/api", () => ({ loadConnectors: loadConnectorsMock }));
vi.mock("./stand-ins", () => ({
	SettingsPlaceholder: stubComponents.SettingsPlaceholder,
	PanelPlaceholder: stubComponents.PanelPlaceholder,
	DialogPlaceholder: stubComponents.DialogPlaceholder,
	PageOpening: stubComponents.PageOpening,
	WorkspaceDialogPlaceholder: stubComponents.WorkspaceDialogPlaceholder,
}));

import Shell from "./Shell.vue";
import { modelMenuAsked } from "./models";

class FakeMediaQueryList extends EventTarget {
	matches: boolean;
	constructor(matches: boolean) {
		super();
		this.matches = matches;
	}
}

describe("Shell", () => {
	let wideMql: FakeMediaQueryList;
	let panelMql: FakeMediaQueryList;
	const assignSpy = vi.fn();
	const originalLocation = window.location;

	beforeEach(() => {
		vi.useFakeTimers();
		history.replaceState(null, "", "/");
		wideMql = new FakeMediaQueryList(true);
		panelMql = new FakeMediaQueryList(true);
		vi.stubGlobal("matchMedia", (query: string) => (query.includes("768") ? wideMql : panelMql));
		afterLoadCallbacks.length = 0;
		keyboardFrameRef.value = null;

		accountState.me.value = {
			user: { id: "u1", email: "admin@example.com", name: "Ada", role: "admin", adminScope: "org" },
			credits: { used: 0, limit: 100, remaining: 100, extra: 0, resetsAt: new Date().toISOString(), request: null },
			dashboards: { enabled: false, embedOrigin: null },
			sites: [],
		};
		accountState.refreshCredits.mockReset().mockResolvedValue(undefined);
		accountState.signOut.mockReset().mockResolvedValue(undefined);

		threadState.current.value = "t1";
		threadState.currentThread.value = {
			id: "t1",
			title: "Morning chat",
			updatedAt: new Date().toISOString(),
			messages: 1,
		};
		threadState.currentWorkspace.value = undefined;
		threadState.loading.value = false;
		threadState.refresh.mockReset().mockResolvedValue(undefined);
		threadState.open.mockReset().mockResolvedValue(undefined);
		threadState.resume.mockReset().mockResolvedValue(undefined);
		threadState.start.mockClear();

		settingsState.settings.open = false;
		settingsState.settings.tab = "account";
		settingsState.settings.schedule = null;
		settingsState.openSettings.mockClear();

		workspaceState.openWorkspaceKey.value = null;
		workspaceState.openDashboardKey.value = "";
		workspaceState.openSiteId.value = "";
		workspaceState.openWorkspace.value = null;
		workspaceState.dropDashboardKey.mockClear();
		accountState.dashboardsFeature.value = { enabled: false, embedOrigin: null };
		workspaceState.showWorkspace.mockClear();
		workspaceState.workspaceById.mockReset().mockReturnValue(undefined);

		toastMock.success.mockReset();
		toastMock.error.mockReset();
		loadConnectorsMock.mockReset().mockResolvedValue(undefined);
		handOverMock.mockReset();
		openWorkspaceDialogMock.mockReset();
		workspaceDialogUsed.value = false;
		pendingDialogRef.value = null;
		panelItemRef.value = null;
		closePanelMock.mockClear();
		assignSpy.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		Reflect.deleteProperty(window, "navigation");
		Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
		history.replaceState(null, "", "/");
		document.body.innerHTML = "";
	});

	it("handles desktop sidebar, keyboard frame, shortcuts, breadcrumbs, schedule button, admin navigation, and workspace flow", async () => {
		const navTarget = new EventTarget();
		Object.defineProperty(window, "navigation", { configurable: true, value: navTarget });
		const locationProxy = new Proxy(originalLocation, {
			get(target, prop): unknown {
				if (prop === "assign") return assignSpy;
				const value: unknown = Reflect.get(target, prop);
				return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
			},
		});
		Object.defineProperty(window, "location", { configurable: true, value: locationProxy });

		workspaceState.workspaceById.mockReturnValue({ id: "w1", slug: "eng", name: "Engineering" });
		threadState.currentWorkspace.value = "w1";
		threadState.currentThread.value = {
			id: "t1",
			title: "Release notes",
			updatedAt: new Date().toISOString(),
			messages: 2,
			workspaceId: "w1",
			scheduleId: "sched-1",
		};
		keyboardFrameRef.value = { height: 500, top: 20 };

		const wrapper = mount(Shell);
		await flushPromises();
		await nextTick();

		expect(wrapper.get("[data-slot='shell']").attributes("style")).toContain("height: 500px");

		// Breadcrumb parent opens workspace.
		await wrapper.get("[data-crumb='Engineering']").trigger("click");
		expect(workspaceState.showWorkspace).toHaveBeenCalledWith("eng");
		await flushPromises();
		await nextTick();

		// WorkspacePage events & slots.
		expect(wrapper.find("[data-stub='workspace-page']").exists()).toBe(true);
		await wrapper.get("[data-ws='open-chat']").trigger("click");
		expect(threadState.open).toHaveBeenCalledWith("t9");
		await wrapper.get("[data-ws='ask']").trigger("click");
		expect(handOverMock).toHaveBeenCalledWith("t-new", expect.objectContaining({ text: "Hi workspace" }));
		await wrapper.get("[data-ws='deleted']").trigger("click");
		await wrapper.get("[data-ws='new-chat']").trigger("click");

		// Mobile slot buttons on WorkspacePage.
		await wrapper.get("[data-stub='workspace-page'] button[aria-label='Chats']").trigger("click");
		await nextTick();
		await flushPromises();
		expect(wrapper.find("[data-stub='bottom-sheet']").exists()).toBe(true);
		await wrapper.get("[data-stub='workspace-page'] button[aria-label='New chat']").trigger("click");

		// Mobile sheet ChatsPanel events.
		const sheetPanel = wrapper.get("[data-stub='chats-panel-sheet']");
		await sheetPanel.get("[data-act='open-usage']").trigger("click");
		expect(settingsState.openSettings).toHaveBeenCalledWith("usage");

		// Switch back to chat -> calls resume() and closes panel.
		workspaceState.openWorkspaceKey.value = null;
		await nextTick();
		expect(threadState.resume).toHaveBeenCalled();

		// Schedule button in chat header opens schedule settings.
		await wrapper.get("[data-slot='chat-schedule']").trigger("click");
		expect(settingsState.openSettings).toHaveBeenCalledWith("schedules", "sched-1");

		// ChatView events.
		await wrapper.get("[data-chat='saved']").trigger("click");
		expect(threadState.refresh).toHaveBeenCalled();
		expect(accountState.refreshCredits).toHaveBeenCalled();
		await wrapper.get("[data-chat='refused']").trigger("click");
		await wrapper.get("[data-chat='open-memory']").trigger("click");
		expect(settingsState.openSettings).toHaveBeenCalledWith("memory");

		// Sidebar menu: Admin triggers openAdmin, navigateerror/timeout/pageshow clear openingAdmin.
		const sidebar = wrapper.get("[data-stub='chats-panel-sidebar']");
		await sidebar.get("[data-act='select-ws']").trigger("click");
		expect(workspaceState.showWorkspace).toHaveBeenCalledWith("eng");
		workspaceState.openWorkspaceKey.value = null;
		await nextTick();
		await sidebar.get("[data-act='open-usage']").trigger("click");
		expect(settingsState.openSettings).toHaveBeenCalledWith("usage");

		// Chat header mobile buttons + closing BottomSheet via v-model:open.
		await wrapper.get("[data-slot='chat-header'] button[aria-label='Chats']").trigger("click");
		await nextTick();
		await wrapper.get("[data-sheet='close']").trigger("click");
		await wrapper.get("[data-slot='chat-header'] button[aria-label='New chat']").trigger("click");

		// WorkspaceDialogs mounts when workspaceDialogUsed becomes true.
		workspaceDialogUsed.value = true;
		await nextTick();
		await flushPromises();
		expect(wrapper.find("[data-stub='WorkspaceDialogs']").exists()).toBe(true);

		await sidebar.get("[data-menu='Admin']").trigger("click");
		await flushPromises();
		expect(assignSpy).toHaveBeenCalledWith("/admin");
		expect(wrapper.find("[data-stub='PageOpening']").exists()).toBe(true);

		navTarget.dispatchEvent(new Event("navigateerror"));
		await nextTick();
		expect(wrapper.find("[data-stub='PageOpening']").exists()).toBe(false);

		// Re-trigger openAdmin and clear via persisted pageshow.
		await sidebar.get("[data-menu='Admin']").trigger("click");
		await nextTick();
		window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
		await nextTick();
		expect(wrapper.find("[data-stub='PageOpening']").exists()).toBe(false);

		// Re-trigger openAdmin and clear via timeout.
		await sidebar.get("[data-menu='Admin']").trigger("click");
		await nextTick();
		vi.advanceTimersByTime(20_000);
		await nextTick();
		expect(wrapper.find("[data-stub='PageOpening']").exists()).toBe(false);

		// Settings & Sign out menu items, new workspace, open usage.
		await sidebar.get("[data-menu='Settings']").trigger("click");
		await sidebar.get("[data-menu='Sign out']").trigger("click");
		expect(accountState.signOut).toHaveBeenCalled();
		await sidebar.get("[data-act='new-ws']").trigger("click");
		expect(openWorkspaceDialogMock).toHaveBeenCalledWith(expect.objectContaining({ kind: "new" }));

		// CreditRequestWatch mounts when a credit request is pending.
		accountState.me.value = {
			...accountState.me.value!,
			credits: { ...accountState.me.value!.credits, request: { status: "pending", credits: null, createdAt: new Date().toISOString() } },
		};
		await nextTick();
		await flushPromises();
		expect(wrapper.find("[data-stub='CreditRequestWatch']").exists()).toBe(true);

		// Side panel and media query resize transitions.
		panelItemRef.value = { key: "file:1" };
		panelMql.matches = false;
		panelMql.dispatchEvent(new Event("change"));
		wideMql.matches = false;
		wideMql.dispatchEvent(new Event("change"));
		await nextTick();
		await flushPromises();
		expect(wrapper.find("[data-stub='SidePanel']").exists()).toBe(true);

		// modelMenuAsked resets when current thread changes.
		modelMenuAsked.value = true;
		threadState.current.value = "t2";
		await nextTick();
		expect(modelMenuAsked.value).toBe(false);

		wrapper.unmount();
	});

	it("opens a Dashboard full width at ?w=&d= where Dashboards are on, and follows Back to its workspace", async () => {
		accountState.dashboardsFeature.value = { enabled: true, embedOrigin: "https://embed.example.org" };
		history.replaceState(null, "", "/?w=eng&d=sales");
		workspaceState.openWorkspaceKey.value = "eng";
		workspaceState.openDashboardKey.value = "sales";
		workspaceState.openWorkspace.value = { id: "w1", slug: "eng", name: "Engineering", dashboards: [{ id: "d1", slug: "sales" }] };
		const wrapper = mount(Shell);
		await flushPromises();
		const page = wrapper.get("[data-stub='dashboard-page']");
		expect([page.attributes("data-workspace"), page.attributes("data-dashboard")]).toEqual(["eng", "sales"]);
		expect(wrapper.find("[data-stub='workspace-page']").exists()).toBe(false);

		history.pushState(null, "", "/?w=eng");
		dispatchEvent(new PopStateEvent("popstate"));
		await flushPromises();
		expect(wrapper.find("[data-stub='dashboard-page']").exists()).toBe(false);
		expect(wrapper.find("[data-stub='workspace-page']").exists()).toBe(true);

		history.pushState(null, "", "/?w=eng&d=sales");
		dispatchEvent(new PopStateEvent("popstate"));
		await flushPromises();
		expect(wrapper.find("[data-stub='dashboard-page']").exists()).toBe(true);
		wrapper.unmount();
	});

	it("opens a Frappe site at ?site=, and follows Back to the chat", async () => {
		accountState.sites.value = [{ id: "erp.example.org", name: "ERP", address: "https://erp.example.org/app", hideTop: 0 }];
		workspaceState.openSiteId.value = "erp.example.org";
		const wrapper = mount(Shell);
		await flushPromises();
		expect(wrapper.get("[data-stub='site-page']").attributes("data-site")).toBe("ERP");

		history.pushState(null, "", "/?t=t1");
		dispatchEvent(new PopStateEvent("popstate"));
		await flushPromises();
		expect(wrapper.find("[data-stub='site-page']").exists()).toBe(false);
		expect(wrapper.find("[data-stub='chat-view']").exists()).toBe(true);
		wrapper.unmount();
	});

	it("opens the workspace page for a Dashboard's address where Dashboards are off, and drops the ?d=", async () => {
		history.replaceState(null, "", "/?w=eng&d=sales");
		workspaceState.openWorkspaceKey.value = "eng";
		workspaceState.openDashboardKey.value = "sales";
		const wrapper = mount(Shell);
		await flushPromises();
		expect(location.search).toBe("?w=eng");
		expect(wrapper.find("[data-stub='dashboard-page']").exists()).toBe(false);
		expect(wrapper.get("[data-stub='workspace-page']").attributes("data-slug")).toBe("eng");
		wrapper.unmount();
	});

	it("handles Cmd+Shift+, shortcut, narrow-screen afterLoad, old memory link, popstate, and connector return params", async () => {
		wideMql.matches = false;
		history.replaceState(null, "", "/?settings=connectors&connector=c1");
		const w1 = mount(Shell);
		await flushPromises();
		expect(settingsState.openSettings).toHaveBeenCalledWith("connectors", "c1");
		expect(loadConnectorsMock).toHaveBeenCalledTimes(1);
		expect(toastMock.success).toHaveBeenCalledWith("Connected");
		// Run narrow-screen afterLoad callbacks.
		for (const cb of afterLoadCallbacks) cb();
		await flushPromises();
		w1.unmount();

		// Connector error param.
		history.replaceState(null, "", "/?settings=connectors&connector_error=Denied");
		const w2 = mount(Shell);
		await flushPromises();
		expect(toastMock.error).toHaveBeenCalledWith("Denied");
		w2.unmount();

		// Old ?view=memory link + Cmd+Shift+, shortcut + popstate.
		settingsState.settings.open = false;
		settingsState.openSettings.mockClear();
		history.replaceState(null, "", "/?view=memory");
		const w3 = mount(Shell);
		expect(settingsState.openSettings).toHaveBeenCalledWith("memory");
		expect(location.search).not.toContain("view=memory");

		// popstate with settings param, then without.
		history.replaceState(null, "", "/?settings=schedules&schedule=s9&w=eng");
		window.dispatchEvent(new Event("popstate"));
		expect(settingsState.openSettings).toHaveBeenCalledWith("schedules", "s9");
		expect(workspaceState.openWorkspaceKey.value).toBe("eng");

		history.replaceState(null, "", "/");
		window.dispatchEvent(new Event("popstate"));
		expect(settingsState.settings.open).toBe(false);
		w3.unmount();

		// Fresh Shell where settingsUsed is still false: non-shortcut ignored, Cmd+Shift+, opens settings.
		settingsState.settings.open = false;
		settingsState.openSettings.mockClear();
		history.replaceState(null, "", "/?settings=usage");
		const w4 = mount(Shell);
		expect(settingsState.openSettings).toHaveBeenCalledWith("usage", null);
		settingsState.settings.open = false;
		await nextTick();
		expect(location.search).toBe("");
		w4.unmount();

		settingsState.settings.open = false;
		settingsState.openSettings.mockClear();
		history.replaceState(null, "", "/");
		const w5 = mount(Shell);
		const ignoredKey = new KeyboardEvent("keydown", { code: "KeyA", cancelable: true });
		window.dispatchEvent(ignoredKey);
		expect(ignoredKey.defaultPrevented).toBe(false);
		const shortcut = new KeyboardEvent("keydown", { code: "Comma", metaKey: true, shiftKey: true, cancelable: true });
		window.dispatchEvent(shortcut);
		expect(shortcut.defaultPrevented).toBe(true);
		expect(settingsState.openSettings).toHaveBeenCalledTimes(1);
		w5.unmount();
	});
});
