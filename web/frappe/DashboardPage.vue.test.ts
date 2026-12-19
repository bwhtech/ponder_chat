// @vitest-environment happy-dom
import { flushPromises, shallowMount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";

const api = await vi.hoisted(async () => {
	const { ref } = await import("vue");
	const site = () => ({ id: "erp.example.org", name: "ERP", url: "https://erp.example.org", status: "connected" });
	const frappeSites = ref([site()]);
	return {
		frappeSites,
		loadFrappeSites: vi.fn(async () => void (frappeSites.value = [site()])),
		loadDashboards: vi.fn(),
		loadDashboard: vi.fn(),
		signInUrl: vi.fn(),
		disconnect: vi.fn(),
	};
});
vi.mock("./api", () => api);
vi.mock("frappe-ui", () => ({ Button: { template: "<button />" }, Dropdown: { template: "<div />" }, Skeleton: { template: "<div />" } }));
vi.mock("frappe-ui/charts", () => ({ NumberCard: { template: "<div />" } }));
vi.mock("../toasts", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: DashboardPage } = await import("./DashboardPage.vue");

beforeEach(() => vi.clearAllMocks());

it("reads a site that does not answer once", async () => {
	api.loadDashboards.mockRejectedValueOnce(new Error("The site did not answer. Try again.")).mockReturnValue(new Promise(() => {}));
	const page = shallowMount(DashboardPage, { props: { site: "erp.example.org", name: "" } });
	await flushPromises();
	expect(api.loadFrappeSites).toHaveBeenCalledOnce();
	expect(api.loadDashboards).toHaveBeenCalledOnce();
	page.unmount();
});

it("keeps the dashboard picked last when an earlier one answers late", async () => {
	const blocks = (text: string) => [{ kind: "heading", text }];
	const answers = new Map<string, () => void>();
	api.loadDashboards.mockResolvedValue(["Selling", "Stock"].map((name) => ({ name, title: name, parent: null })));
	api.loadDashboard.mockImplementation(
		(_site: string, name: string) => new Promise((resolve) => answers.set(name, () => resolve({ name, title: name, href: "", blocks: blocks(name) }))),
	);
	const page = shallowMount(DashboardPage, { props: { site: "erp.example.org", name: "Selling" } });
	await flushPromises();
	await page.setProps({ name: "Stock" });
	answers.get("Stock")!();
	answers.get("Selling")!();
	await flushPromises();
	expect(page.get("h2").text()).toBe("Stock");
	page.unmount();
});
