// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DASHBOARD_AUTH_REQUIRED_MESSAGE, DASHBOARD_ROUTE_MESSAGE, type DashboardLaunchResult } from "../../shared/dashboards";
import type { Me } from "../account";
import { ApiError } from "../api";
import { DASHBOARD_EMBED_CHANNEL, type WorkspaceDashboard } from "./dashboards";
import type { WorkspaceDetail, WorkspaceSummary } from "./store";

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string) =>
		vue.defineComponent({
			name,
			inheritAttrs: false,
			setup:
				(_, { slots }) =>
				() =>
					vue.h("div", { "data-stub": name }, slots.default?.()),
		});
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, disabled: Boolean, loading: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", disabled: props.disabled, onClick: () => emit("click") }, [props.label, slots.default?.()]),
	});
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => { label: string; onClick: () => void }[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.trigger?.(),
					...props.options.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const Breadcrumbs = vue.defineComponent({
		name: "Breadcrumbs",
		props: { items: { type: Array as () => { label: string }[], default: () => [] } },
		setup: (props) => () =>
			vue.h(
				"ol",
				{ "data-stub": "Breadcrumbs" },
				props.items.map((item) => vue.h("li", item.label)),
			),
	});
	/** The chat beside the Dashboard: which Dashboard and page it is about, and Close. */
	const Drawer = vue.defineComponent({
		name: "DashboardChatDrawer",
		props: { dashboard: { type: Object as () => { title: string }, required: true }, currentPath: { type: String, default: null } },
		emits: ["close"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("aside", { "data-slot": "dashboard-chat-drawer", "data-path": props.currentPath ?? "" }, [
					props.dashboard.title,
					vue.h("button", { type: "button", "data-close": "", onClick: () => emit("close") }),
				]),
	});
	return { slotted, Button, Dropdown, Breadcrumbs, Drawer };
});

const mocks = vi.hoisted(() => ({
	getDashboard: vi.fn<(workspaceId: string, idOrSlug: string) => Promise<WorkspaceDashboard>>(),
	launchDashboard: vi.fn<(workspaceId: string, idOrSlug: string) => Promise<DashboardLaunchResult>>(),
	deleteDashboard: vi.fn<(workspaceId: string, dashboardId: string) => Promise<void>>(),
	openingWorkspace: vi.fn<(idOrSlug: string) => Promise<WorkspaceDetail>>(),
	authenticate: vi.fn<(workspaceId: string, connector: { id: string }, options: { forDashboard?: boolean; signal?: AbortSignal }) => Promise<boolean>>(),
	changeSettings: vi.fn<(workspaceId: string, connectorId: string, changes: { enabled?: boolean }) => Promise<unknown>>(),
	danger: vi.fn<(options: { title: string; onConfirm: () => Promise<void> }) => void>(),
}));

vi.mock("frappe-ui", () => ({ Button: stubs.Button, Dropdown: stubs.Dropdown, LoadingIndicator: stubs.slotted("LoadingIndicator"), Skeleton: stubs.slotted("Skeleton") }));
vi.mock("../breadcrumbs", () => ({ Breadcrumbs: stubs.Breadcrumbs }));
vi.mock("../dialogs", () => ({ dialog: { danger: (options: { title: string; onConfirm: () => Promise<void> }) => mocks.danger(options) } }));
vi.mock("../toasts", () => ({ toast: { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() } }));
vi.mock("./DashboardChatDrawer.vue", () => ({ default: stubs.Drawer }));
vi.mock("./connectors", () => ({
	authenticateWorkspaceOAuth: mocks.authenticate,
	changeWorkspaceConnectorSettings: (workspaceId: string, connectorId: string, changes: { enabled?: boolean }) => mocks.changeSettings(workspaceId, connectorId, changes),
}));
vi.mock("./dashboards", async (importOriginal) => ({
	...(await importOriginal<typeof import("./dashboards")>()),
	getDashboard: (workspaceId: string, idOrSlug: string) => mocks.getDashboard(workspaceId, idOrSlug),
	launchDashboard: (workspaceId: string, idOrSlug: string) => mocks.launchDashboard(workspaceId, idOrSlug),
	deleteDashboard: (workspaceId: string, dashboardId: string) => mocks.deleteDashboard(workspaceId, dashboardId),
}));
vi.mock("./store", async (importOriginal) => ({
	...(await importOriginal<typeof import("./store")>()),
	openingWorkspace: (idOrSlug: string) => mocks.openingWorkspace(idOrSlug),
}));

import { me } from "../account";
import { phone } from "../phone";
import { sidebarChange } from "./dashboard-actions";
import DashboardPage from "./DashboardPage.vue";
import { workspaces } from "./store";

const EMBED = "https://embed.example.test";
const ERP = "https://erp.example.test";

const dashboard = (changes: Partial<WorkspaceDashboard> = {}): WorkspaceDashboard => ({
	id: "d1",
	slug: "sales",
	title: "Sales",
	icon: null,
	description: "",
	sharedConnectorId: "c1",
	connectorName: "ERP",
	connectorSlug: "erp",
	mcpUrl: `${ERP}/api/method/mcp`,
	frappeOrigin: ERP,
	path: "/app/sales-invoice",
	status: "connected",
	lastError: null,
	createdAt: "2026-12-18T10:00:00.000Z",
	updatedAt: "2026-12-18T10:00:00.000Z",
	...changes,
});

const summary = {
	id: "w1",
	slug: "eng",
	name: "Eng",
	access: "owner",
	dashboards: [{ id: "d1", slug: "sales", title: "Sales", icon: null, sharedConnectorId: "c1", path: "/app/sales-invoice" }],
} as unknown as WorkspaceSummary;
const detail = { ...summary, connectors: [{ id: "c1", name: "ERP", connectionId: "k1" }], documents: [], members: [], teams: [] } as unknown as WorkspaceDetail;

const launched = (n = 1): DashboardLaunchResult => ({ ok: true, launchUrl: `${EMBED}/__ponder/launch?t=${n}`, frappeOrigin: ERP, embedOrigin: EMBED });

let wrapper: VueWrapper | undefined;
async function open() {
	// Not in the document: happy-dom loads no frame page, and logs each frame it is asked to load.
	wrapper = mount(DashboardPage, { props: { workspaceKey: "eng", dashboardKey: "sales" } });
	await flushPromises();
	return wrapper;
}
const body = (page: VueWrapper) => page.get("[data-slot=dashboard-body]");
const openInFrappe = (page: VueWrapper) => page.get("[data-slot=dashboard-open-in-frappe]").attributes("href");

/**
 * The window of the Dashboard's frame. Out of the document a frame has none: each frame gets
 * one of its own here, which is what a message from that frame comes from.
 */
function frameWindow(page: VueWrapper): MessageEventSource {
	const frame = page.get<HTMLIFrameElement>("[data-slot=dashboard-frame]").element;
	if (!Object.hasOwn(frame, "contentWindow")) Object.defineProperty(frame, "contentWindow", { value: { name: "frame" } });
	return frame.contentWindow as unknown as MessageEventSource;
}

/** A message to the page as a frame's: from `origin`, sent by `source`. */
function post(data: unknown, origin: string, source: MessageEventSource | null) {
	window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
}

beforeEach(() => {
	history.replaceState(null, "", "/?w=eng&d=sales");
	me.value = { user: { id: "u1" }, credits: { remaining: 5 }, dashboards: { enabled: true, embedOrigin: EMBED } } as unknown as Me;
	workspaces.value = [summary];
	mocks.openingWorkspace.mockResolvedValue(detail);
	mocks.getDashboard.mockResolvedValue(dashboard());
	let n = 0;
	mocks.launchDashboard.mockImplementation(async () => launched(++n));
});

afterEach(() => {
	wrapper?.unmount();
	wrapper = undefined;
	workspaces.value = [];
	me.value = null;
	vi.clearAllMocks();
});

describe("a Dashboard, full width", () => {
	it("shows its page in a frame from the embed host, under its workspace's name", async () => {
		const page = await open();
		const frame = page.get("[data-slot=dashboard-frame]");
		expect(frame.attributes("src")).toBe(`${EMBED}/__ponder/launch?t=1`);
		expect(frame.attributes("referrerpolicy")).toBe("no-referrer");
		expect(page.get("[data-stub=Breadcrumbs]").text()).toBe("EngSales");
		expect(openInFrappe(page)).toBe(`${ERP}/app/sales-invoice`);
	});

	it("follows the page the frame shows, and hears nothing from another site or another frame", async () => {
		const page = await open();
		const frame = frameWindow(page);

		post({ type: DASHBOARD_ROUTE_MESSAGE, path: "/evil" }, "https://evil.example.test", frame);
		post({ type: DASHBOARD_ROUTE_MESSAGE, path: "/other-frame" }, EMBED, window);
		post({ type: DASHBOARD_ROUTE_MESSAGE, path: "//evil.example.test/x" }, EMBED, frame);
		await flushPromises();
		expect(openInFrappe(page)).toBe(`${ERP}/app/sales-invoice`);

		post({ type: DASHBOARD_ROUTE_MESSAGE, path: "/app/sales-invoice/SINV-0001" }, EMBED, frame);
		await flushPromises();
		expect(openInFrappe(page)).toBe(`${ERP}/app/sales-invoice/SINV-0001`);
	});

	it("drops the frame when the site refuses the sign-in, and signing in again opens it", async () => {
		const page = await open();
		const frame = frameWindow(page);
		post({ type: DASHBOARD_AUTH_REQUIRED_MESSAGE, reason: "needs_sign_in" }, EMBED, frame);
		await flushPromises();
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(false);
		expect(page.get("[data-slot=dashboard-blocked]").attributes("data-reason")).toBe("needs_sign_in");
		expect(page.get("[data-slot=dashboard-blocked]").text()).toContain("Sign in to ERP again");

		mocks.authenticate.mockResolvedValue(true);
		await page.get("[data-slot=dashboard-fix]").trigger("click");
		await flushPromises();
		expect(mocks.authenticate).toHaveBeenCalledWith("w1", expect.objectContaining({ id: "c1" }), expect.any(Object));
		expect(page.get("[data-slot=dashboard-frame]").attributes("src")).toBe(`${EMBED}/__ponder/launch?t=2`);
	});
});

describe("a Dashboard that can't open", () => {
	it("stops its sign-in when the person leaves before it starts, so this tab stays where they went", async () => {
		mocks.getDashboard.mockResolvedValueOnce(dashboard({ status: "not_connected" }));
		mocks.authenticate.mockReturnValue(new Promise(() => undefined));
		const page = await open();
		await page.get("[data-slot=dashboard-fix]").trigger("click");
		// A second tap waits for the first: it starts nothing, and leaving still stops the first.
		await page.get("[data-slot=dashboard-fix]").trigger("click");
		expect(mocks.authenticate).toHaveBeenCalledTimes(1);
		const signal = mocks.authenticate.mock.calls[0]?.[2].signal;
		expect(signal?.aborted).toBe(false);

		page.unmount();

		expect(signal?.aborted).toBe(true);
	});

	it("asks a person who never connected to sign in, and opens once they did", async () => {
		mocks.getDashboard.mockResolvedValueOnce(dashboard({ status: "not_connected" }));
		mocks.authenticate.mockResolvedValue(true);
		const page = await open();
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(false);
		expect(page.get("[data-slot=dashboard-blocked]").attributes("data-reason")).toBe("not_connected");
		expect(page.get("[data-slot=dashboard-fix]").text()).toBe("Sign in to ERP");

		await page.get("[data-slot=dashboard-fix]").trigger("click");
		await flushPromises();
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(true);
	});

	it("turns a Connector the person turned off back on", async () => {
		mocks.getDashboard.mockResolvedValueOnce(dashboard({ status: "disabled" }));
		mocks.changeSettings.mockResolvedValue({});
		const page = await open();
		expect(page.get("[data-slot=dashboard-fix]").text()).toBe("Turn on connector");

		await page.get("[data-slot=dashboard-fix]").trigger("click");
		await flushPromises();
		expect(mocks.changeSettings).toHaveBeenCalledWith("w1", "c1", { enabled: true });
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(true);
	});

	it("offers the page on the site when the site takes the sign-in only for MCP", async () => {
		mocks.launchDashboard.mockResolvedValueOnce({ ok: false, reason: "scope_restricted", message: "Only for MCP." });
		const page = await open();
		const blocked = page.get("[data-slot=dashboard-blocked]");
		expect(blocked.attributes("data-reason")).toBe("scope_restricted");
		expect(blocked.find("[data-slot=dashboard-fix]").exists()).toBe(false);
		expect(blocked.get("a").attributes("href")).toBe(`${ERP}/app/sales-invoice`);
	});

	it("says there is no Dashboard here when it is gone, with the way back", async () => {
		mocks.getDashboard.mockRejectedValueOnce(new ApiError("Not found", 404));
		const page = await open();
		expect(body(page).attributes("data-phase")).toBe("missing");
		expect(page.text()).toContain("No dashboard here");
		expect(page.find("[data-slot=dashboard-chat-toggle]").exists()).toBe(false);
		await page
			.findAll("button")
			.find((each) => each.text() === "Back to workspace")
			?.trigger("click");
		expect(location.search).toBe("?w=eng");
	});

	it("offers Try again when it could not load", async () => {
		mocks.getDashboard.mockRejectedValueOnce(new Error("Network down"));
		const page = await open();
		expect(body(page).attributes("data-phase")).toBe("failed");
		await page
			.findAll("button")
			.find((each) => each.text() === "Try again")
			?.trigger("click");
		await flushPromises();
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(true);
	});
});

describe("another tab with a Dashboard", () => {
	const channels: BroadcastChannel[] = [];
	const otherTab = (frappeOrigin: string) => {
		const channel = new BroadcastChannel(DASHBOARD_EMBED_CHANNEL);
		channels.push(channel);
		channel.postMessage({ type: "launched", frappeOrigin, tabId: "other-tab" });
	};
	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

	afterEach(() => {
		for (const channel of channels.splice(0)) channel.close();
	});

	it("pauses the frame for another Frappe site, and Reload this dashboard shows it again", async () => {
		const page = await open();
		otherTab(ERP);
		await settle();
		expect(body(page).attributes("data-phase")).toBe("frame");

		otherTab("https://crm.example.test");
		await settle();
		expect(body(page).attributes("data-phase")).toBe("paused");
		expect(page.find("[data-slot=dashboard-frame]").exists()).toBe(false);

		await page
			.get("[data-slot=dashboard-paused]")
			.findAll("button")
			.find((each) => each.text() === "Reload this dashboard")
			?.trigger("click");
		await flushPromises();
		expect(page.get("[data-slot=dashboard-frame]").attributes("src")).toBe(`${EMBED}/__ponder/launch?t=2`);
	});
});

describe("the Dashboard's chat", () => {
	it("is closed at first, opens beside the page with the page it shows, and closes", async () => {
		const page = await open();
		const toggle = page.get("[data-slot=dashboard-chat-toggle]");
		expect(page.find("[data-slot=dashboard-chat-drawer]").exists()).toBe(false);
		expect(toggle.attributes("aria-pressed")).toBe("false");

		await toggle.trigger("click");
		expect(toggle.attributes("aria-pressed")).toBe("true");
		const frame = frameWindow(page);
		post({ type: DASHBOARD_ROUTE_MESSAGE, path: "/app/item" }, EMBED, frame);
		await flushPromises();
		expect(page.get("[data-slot=dashboard-chat-drawer]").attributes("data-path")).toBe("/app/item");
		// The frame stays: its launch is good once, so the chat opening must not load it again.
		expect(page.get("[data-slot=dashboard-frame]").attributes("src")).toBe(`${EMBED}/__ponder/launch?t=1`);

		await page.get("[data-close]").trigger("click");
		expect(page.find("[data-slot=dashboard-chat-drawer]").exists()).toBe(false);
	});
});

describe("a change made in the sidebar", () => {
	it("shows the new title in place, and opens the new page when that changed", async () => {
		const page = await open();
		const frame = () => page.get("[data-slot=dashboard-frame]").attributes("src");

		sidebarChange.value = { workspaceId: "w1", edited: dashboard({ title: "Sales overview" }) };
		await flushPromises();
		expect(page.get("[data-stub=Breadcrumbs]").text()).toBe("EngSales overview");
		expect(frame()).toBe(`${EMBED}/__ponder/launch?t=1`);

		sidebarChange.value = { workspaceId: "w1", edited: dashboard({ path: "/app/quotation" }) };
		await flushPromises();
		expect(frame()).toBe(`${EMBED}/__ponder/launch?t=2`);
	});
});

describe("Edit and Delete", () => {
	afterEach(() => (phone.value = false));

	it("are in the header only on a phone", async () => {
		const page = await open();
		expect(page.find("[data-option]").exists()).toBe(false);
		phone.value = true;
		await flushPromises();
		expect(page.findAll("[data-option]").map((option) => option.text())).toEqual(["Edit", "Delete"]);
	});

	it("Delete asks first, then goes back to the workspace", async () => {
		phone.value = true;
		mocks.deleteDashboard.mockResolvedValue(undefined);
		const page = await open();
		await page.get("[data-option=Delete]").trigger("click");
		const asked = mocks.danger.mock.lastCall?.[0];
		expect(asked?.title).toBe("Delete this dashboard?");
		await asked?.onConfirm();
		expect(mocks.deleteDashboard).toHaveBeenCalledWith("w1", "d1");
		expect(location.search).toBe("?w=eng");
	});
});
