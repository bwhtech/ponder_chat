// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DASHBOARD_AUTH_REQUIRED_MESSAGE, DASHBOARD_ROUTE_MESSAGE } from "../../shared/dashboards";
import { keepOnlyWorkspaces, peekWorkspace, writeWorkspace } from "./cache";
import { blockedCopy, createEmbedCoordinator, DASHBOARD_EMBED_CHANNEL, forgetDashboard, frameMessage, framePath, rememberDashboard, type WorkspaceDashboard } from "./dashboards";
import {
	dashboardInUrl,
	dropDashboardKey,
	openDashboardKey,
	openSiteId,
	openWorkspaceKey,
	replaceDashboardKey,
	showDashboard,
	showSite,
	showWorkspace,
	workspaces,
	type WorkspaceDetail,
	type WorkspaceSummary,
} from "./store";

vi.mock("../account", async () => {
	const { ref } = await import("vue");
	return { me: ref(null) };
});

vi.mock("../boot", () => ({ fromBoot: () => undefined }));

const dashboard = (changes: Partial<WorkspaceDashboard> = {}): WorkspaceDashboard => ({
	id: "d1",
	slug: "sales",
	title: "Sales",
	icon: null,
	description: "",
	sharedConnectorId: "c1",
	connectorName: "ERP",
	connectorSlug: "erp",
	mcpUrl: "https://erp.example.test/api/method/mcp",
	frappeOrigin: "https://erp.example.test",
	path: "/app/sales-invoice",
	status: "connected",
	lastError: null,
	createdAt: "2026-12-18T10:00:00.000Z",
	updatedAt: "2026-12-18T10:00:00.000Z",
	...changes,
});

const summary = (changes: Partial<WorkspaceSummary> = {}) => ({ id: "w1", slug: "eng", name: "Eng", dashboards: [], ...changes }) as unknown as WorkspaceSummary;
const detail = (changes: Partial<WorkspaceDetail> = {}) => ({ id: "w1", slug: "eng", name: "Eng", dashboards: [], ...changes }) as unknown as WorkspaceDetail;

beforeEach(() => {
	history.replaceState(null, "", "/");
	openWorkspaceKey.value = "";
	openDashboardKey.value = "";
	workspaces.value = [];
	keepOnlyWorkspaces(new Set());
});

describe("a Dashboard's address", () => {
	it("opens as ?w=&d= in place of a chat, and the workspace page drops the d", () => {
		history.replaceState(null, "", "/?t=abc");
		showDashboard("eng", "sales");
		expect(location.search).toBe("?w=eng&d=sales");
		expect(dashboardInUrl()).toBe("sales");

		showWorkspace("eng");
		expect(location.search).toBe("?w=eng");
		expect(openDashboardKey.value).toBe("");
	});

	it("gives way to a Frappe site, and takes its place again", () => {
		showDashboard("eng", "sales");
		showSite("erp.example.org");
		expect(location.search).toBe("?site=erp.example.org");
		expect(openDashboardKey.value).toBe("");

		showDashboard("eng", "sales");
		expect(location.search).toBe("?w=eng&d=sales");
		expect(openSiteId.value).toBe("");
	});

	it("reads a d only beside a w", () => {
		history.replaceState(null, "", "/?d=sales");
		expect(dashboardInUrl()).toBe("");
		history.replaceState(null, "", "/?w=eng&d=sales");
		expect(dashboardInUrl()).toBe("sales");
	});

	it("takes the slug in place of an id in the same history entry, only while that Dashboard is open", () => {
		showDashboard("eng", "d1");
		const length = history.length;
		replaceDashboardKey("d1", "sales");
		expect(location.search).toBe("?w=eng&d=sales");
		expect(history.length).toBe(length);

		showDashboard("eng", "d2");
		replaceDashboardKey("d1", "sales");
		expect(location.search).toBe("?w=eng&d=d2");
	});

	it("drops the d when Dashboards are off, and the workspace stays", () => {
		history.replaceState(null, "", "/?w=eng&d=sales");
		openDashboardKey.value = "sales";
		dropDashboardKey();
		expect(location.search).toBe("?w=eng");
		expect(openDashboardKey.value).toBe("");
	});
});

describe("the copies of a workspace's Dashboards", () => {
	it("show a Dashboard added or renamed here in the sidebar and in the workspace kept in memory", () => {
		workspaces.value = [summary()];
		writeWorkspace(detail());

		rememberDashboard("w1", dashboard());
		rememberDashboard("w1", dashboard({ id: "d2", slug: "stock", title: "Stock" }));
		rememberDashboard("w1", dashboard({ title: "Sales this month", icon: "chart-line" }));

		expect(workspaces.value[0]?.dashboards[0]?.icon).toBe("chart-line");
		expect(workspaces.value[0]?.dashboards.map((each) => each.title)).toEqual(["Sales this month", "Stock"]);
		expect(peekWorkspace("w1")?.dashboards.map((each) => each.title)).toEqual(["Sales this month", "Stock"]);

		forgetDashboard("w1", "d1");
		expect(workspaces.value[0]?.dashboards.map((each) => each.id)).toEqual(["d2"]);
		expect(peekWorkspace("w1")?.dashboards.map((each) => each.id)).toEqual(["d2"]);
	});
});

describe("messages from the Dashboard's frame", () => {
	const embed = "https://embed.example.test";
	const frame = {} as Window;
	const message = (data: unknown, changes: Partial<Pick<MessageEvent, "origin" | "source">> = {}) => ({ origin: embed, source: frame as MessageEventSource, data, ...changes });

	it("takes a route only from the embed host's origin and from the frame itself", () => {
		const route = { type: DASHBOARD_ROUTE_MESSAGE, path: "/app/item?x=1#top" };
		expect(frameMessage(message(route), embed, frame)).toEqual({ kind: "route", path: "/app/item?x=1#top" });
		expect(frameMessage(message(route, { origin: "https://evil.example.test" }), embed, frame)).toBeNull();
		expect(frameMessage(message(route, { source: {} as MessageEventSource }), embed, frame)).toBeNull();
		expect(frameMessage(message(route), null, frame)).toBeNull();
	});

	it("keeps only a path on the site", () => {
		expect(framePath("/app")).toBe("/app");
		expect(framePath("//evil.example.test/app")).toBeNull();
		expect(framePath("/\\evil.example.test")).toBeNull();
		expect(framePath("https://evil.example.test/app")).toBeNull();
		expect(framePath(42)).toBeNull();
		expect(framePath("/app\n/x")).toBe("/app/x");
	});

	it("reads a sign-in that ended, and an unknown reason, as needs_sign_in", () => {
		expect(frameMessage(message({ type: DASHBOARD_AUTH_REQUIRED_MESSAGE, reason: "disabled" }), embed, frame)).toEqual({ kind: "auth", reason: "disabled" });
		expect(frameMessage(message({ type: DASHBOARD_AUTH_REQUIRED_MESSAGE, reason: "whatever" }), embed, frame)).toEqual({ kind: "auth", reason: "needs_sign_in" });
		expect(frameMessage(message({ type: DASHBOARD_AUTH_REQUIRED_MESSAGE, reason: "connected" }), embed, frame)).toEqual({ kind: "auth", reason: "needs_sign_in" });
		expect(frameMessage(message("hello"), embed, frame)).toBeNull();
	});
});

describe("a Dashboard that can't open", () => {
	it("offers the one fix for each reason, and none for an MCP-only sign-in", () => {
		expect(blockedCopy("not_connected", "ERP").action).toBe("sign-in");
		expect(blockedCopy("needs_sign_in", "ERP").action).toBe("sign-in");
		expect(blockedCopy("disabled", "ERP").action).toBe("turn-on");
		expect(blockedCopy("error", "ERP").action).toBe("retry");
		expect(blockedCopy("scope_restricted", "ERP").action).toBeNull();
	});
});

describe("tabs that show Dashboards", () => {
	// Vitest threads share Node's BroadcastChannels. Keep these simulated tabs out of DashboardPage's browser.
	const channelName = `${DASHBOARD_EMBED_CHANNEL}:${crypto.randomUUID()}`;
	const opened: BroadcastChannel[] = [];
	const open = () => {
		const channel = new BroadcastChannel(channelName);
		opened.push(channel);
		return channel;
	};
	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

	afterEach(() => {
		for (const channel of opened.splice(0)) channel.close();
	});

	it("pause a tab when another tab opens a Dashboard of another Frappe site, and not for the same site", async () => {
		const first = createEmbedCoordinator(open, "tab-1");
		const second = createEmbedCoordinator(open, "tab-2");
		first.launched("https://erp.example.test");

		second.launched("https://erp.example.test");
		await settle();
		expect(first.paused.value).toBe(false);

		second.launched("https://crm.example.test");
		await settle();
		expect(first.paused.value).toBe(true);
		expect(second.paused.value).toBe(false);

		first.launched("https://erp.example.test");
		expect(first.paused.value).toBe(false);
	});

	it("leave a tab that shows no Dashboard alone", async () => {
		const idle = createEmbedCoordinator(open, "tab-1");
		const other = createEmbedCoordinator(open, "tab-2");
		other.launched("https://crm.example.test");
		await settle();
		expect(idle.paused.value).toBe(false);

		idle.launched("https://erp.example.test");
		idle.release();
		other.launched("https://hr.example.test");
		await settle();
		expect(idle.paused.value).toBe(false);
	});

	it("never pause without BroadcastChannel", () => {
		const alone = createEmbedCoordinator(() => null, "tab-1");
		alone.launched("https://erp.example.test");
		expect(alone.paused.value).toBe(false);
		alone.close();
	});
});
