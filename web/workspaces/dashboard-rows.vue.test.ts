// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDashboard } from "./dashboards";
import type { WorkspaceDetail } from "./store";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string) =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h("div", { "data-stub": name }, [slots.trigger?.(), slots.default?.()]),
		});
	return { slotted, phone: vue.ref(false), sameTab: vue.ref(false) };
});

const mocks = vi.hoisted(() => ({
	signIn: vi.fn<(workspaceId: string, connector: { id: string; name: string }, signal?: AbortSignal) => Promise<boolean>>(),
	showDashboard: vi.fn<(workspace: string, dashboard: string) => void>(),
}));

vi.mock("frappe-ui", () => ({ Button: stubs.slotted("Button"), Dropdown: stubs.slotted("Dropdown") }));
vi.mock("../phone", () => ({ phone: stubs.phone }));
vi.mock("../connectors/sign-in", () => ({ signsInInThisTab: () => stubs.sameTab.value }));
vi.mock("./connectors", () => ({
	authenticateWorkspaceOAuth: (workspaceId: string, connector: { id: string; name: string }, callbacks: { signal?: AbortSignal }) =>
		mocks.signIn(workspaceId, connector, callbacks.signal),
}));
vi.mock("./store", () => ({
	dashboardHref: (workspace: string, dashboard: string) => `/w/${workspace}/d/${dashboard}`,
	showDashboard: (workspace: string, dashboard: string) => mocks.showDashboard(workspace, dashboard),
}));

import { takeDashboardAfterSignIn } from "./sign-in-return";
import WorkspaceDashboards from "./WorkspaceDashboards.vue";

const dashboard = (changes: Partial<WorkspaceDashboard> = {}): WorkspaceDashboard => ({
	id: "d1",
	slug: "headcount",
	title: "Headcount",
	icon: null,
	description: "",
	sharedConnectorId: "c1",
	connectorName: "Insights",
	connectorSlug: null,
	mcpUrl: "https://insights.example.test/api/method/mcp",
	frappeOrigin: "https://insights.example.test",
	path: "/insights/headcount",
	status: "not_connected",
	lastError: null,
	createdAt: "2026-12-18T10:00:00.000Z",
	updatedAt: "2026-12-18T10:00:00.000Z",
	...changes,
});

const workspace = (dashboards: WorkspaceDashboard[]) => ({ id: "w1", slug: "people", name: "People team", dashboards, connectors: [] }) as unknown as WorkspaceDetail;

function mountRows(dashboards: WorkspaceDashboard[]) {
	return mount(WorkspaceDashboards, { props: { workspace: workspace(dashboards), editable: false }, global: { stubs: { WorkspaceIcon: true, WorkspaceSetupCard: true } } });
}

afterEach(() => {
	stubs.phone.value = false;
	stubs.sameTab.value = false;
	sessionStorage.clear();
	vi.clearAllMocks();
});

describe("a dashboard row that needs the person's own sign-in", () => {
	it("on a phone, signs in from the tap and then opens the dashboard, marked connected", async () => {
		stubs.phone.value = true;
		mocks.signIn.mockResolvedValue(true);
		const wrapper = mountRows([dashboard()]);
		const row = wrapper.get('[data-slot="dashboard-open"]');
		expect(row.attributes("aria-label")).toBe("Connect Insights to open Headcount");

		await row.trigger("click", { button: 0 });
		await flushPromises();

		expect(mocks.signIn).toHaveBeenCalledWith("w1", expect.objectContaining({ id: "c1", name: "Insights" }), expect.any(AbortSignal));
		expect(mocks.showDashboard).toHaveBeenCalledWith("people", "headcount");
		expect(wrapper.emitted("changed")?.[0]?.[0]).toEqual([expect.objectContaining({ id: "d1", status: "connected" })]);
	});

	it("on a phone that signs in in this tab, keeps the dashboard to open when the sign-in comes back", async () => {
		stubs.phone.value = true;
		stubs.sameTab.value = true;
		// The tab leaves for the sign-in page: nothing is left to do here.
		mocks.signIn.mockResolvedValue(false);
		const wrapper = mountRows([dashboard()]);

		await wrapper.get('[data-slot="dashboard-open"]').trigger("click", { button: 0 });
		await flushPromises();

		expect(mocks.showDashboard).not.toHaveBeenCalled();
		expect(takeDashboardAfterSignIn({ workspace: "people", connector: "c1", failed: false })).toEqual({ workspace: "people", dashboard: "headcount" });
	});

	it("on a phone, a second tap while a sign-in is on its way does not start another or change where it goes", async () => {
		stubs.phone.value = true;
		stubs.sameTab.value = true;
		let finish: (done: boolean) => void = () => undefined;
		mocks.signIn.mockReturnValue(new Promise((resolve) => (finish = resolve)));
		const wrapper = mountRows([dashboard(), dashboard({ id: "d2", slug: "attrition", title: "Attrition" })]);
		const rows = wrapper.findAll('[data-slot="dashboard-open"]');

		await rows[0]?.trigger("click", { button: 0 });
		await rows[1]?.trigger("click", { button: 0 });

		expect(mocks.signIn).toHaveBeenCalledTimes(1);
		expect(rows[0]?.find(".lucide-loader-circle").exists()).toBe(true);
		finish(false);
		await flushPromises();
		expect(rows[0]?.find(".lucide-loader-circle").exists()).toBe(false);
		expect(takeDashboardAfterSignIn({ workspace: "people", connector: "c1", failed: false })).toEqual({ workspace: "people", dashboard: "headcount" });
	});

	it("does not open the dashboard when the page was left before the sign-in answered", async () => {
		stubs.phone.value = true;
		let finish: (done: boolean) => void = () => undefined;
		mocks.signIn.mockReturnValue(new Promise((resolve) => (finish = resolve)));
		const wrapper = mountRows([dashboard()]);

		await wrapper.get('[data-slot="dashboard-open"]').trigger("click", { button: 0 });
		wrapper.unmount();
		finish(true);
		await flushPromises();

		expect(mocks.showDashboard).not.toHaveBeenCalled();
	});

	it("on a phone, leaving the page before the sign-in starts stops it, and forgets the dashboard", async () => {
		stubs.phone.value = true;
		stubs.sameTab.value = true;
		mocks.signIn.mockReturnValue(new Promise(() => undefined));
		const wrapper = mountRows([dashboard()]);

		await wrapper.get('[data-slot="dashboard-open"]').trigger("click", { button: 0 });
		const signal = mocks.signIn.mock.calls[0]?.[2];
		expect(signal?.aborted).toBe(false);
		wrapper.unmount();

		expect(signal?.aborted).toBe(true);
		expect(takeDashboardAfterSignIn({ workspace: "people", connector: "c1", failed: false })).toBeNull();
	});

	it("on a phone, stays on the workspace when the sign-in is closed", async () => {
		stubs.phone.value = true;
		mocks.signIn.mockResolvedValue(false);
		const wrapper = mountRows([dashboard({ status: "needs_sign_in" })]);

		await wrapper.get('[data-slot="dashboard-open"]').trigger("click", { button: 0 });
		await flushPromises();

		expect(mocks.showDashboard).not.toHaveBeenCalled();
		expect(wrapper.emitted("changed")).toBeUndefined();
	});

	it("wider, opens the dashboard's own page, which asks for the sign-in", async () => {
		const wrapper = mountRows([dashboard()]);
		const row = wrapper.get('[data-slot="dashboard-open"]');
		expect(row.attributes("aria-label")).toBe("Open Headcount");

		await row.trigger("click", { button: 0 });

		expect(mocks.signIn).not.toHaveBeenCalled();
		expect(mocks.showDashboard).toHaveBeenCalledWith("people", "headcount");
	});
});
