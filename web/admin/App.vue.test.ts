// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import App from "./App.vue";
import type { Viewer } from "./api";
import { isMobile } from "./lib/viewport";
import { counts, settingsOpen, viewer, viewerError } from "./store";

const mocks = vi.hoisted(() => ({
	route: { path: "/" },
	replace: vi.fn((_path: string) => Promise.resolve()),
	askViewer: vi.fn(() => Promise.resolve()),
	refreshCounts: vi.fn(() => Promise.resolve()),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	/** A stand-in that shows its name, its label and every slot it gets. */
	const stub = (name: string) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { slots, attrs }) {
				return () =>
					h(
						"div",
						{ "data-stub": name, "data-label": typeof attrs.label === "string" ? attrs.label : undefined, "data-active": String(attrs.active ?? "") },
						Object.values(slots).map((slot) => slot?.({ active: true })),
					);
			},
		});
	const Button = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label }, props.label);
		},
	});
	const names = ["Badge", "DesktopShell", "Dropdown", "FrappeUIProvider", "MobileNav", "MobileNavItem", "MobileShell", "ScrollArea", "Sidebar", "SidebarItem", "SidebarSection"];
	return { Button, ...Object.fromEntries(names.map((name) => [name, stub(name)])) };
});
vi.mock("vue-router", async () => {
	const { defineComponent, h, reactive } = await import("vue");
	mocks.route = reactive({ path: "/" });
	return {
		useRoute: () => mocks.route,
		useRouter: () => ({ replace: mocks.replace }),
		RouterView: defineComponent({ setup: () => () => h("main", { "data-stub": "RouterView" }) }),
	};
});
vi.mock("./store", async () => {
	const { computed, reactive, ref } = await import("vue");
	const viewer = ref<{ user: { adminScope: string | null } } | null | undefined>(undefined);
	return {
		viewer,
		viewerError: ref(false),
		scope: computed(() => viewer.value?.user.adminScope ?? null),
		counts: reactive({ pendingRequests: 0, invited: 0 }),
		settingsOpen: ref(false),
		askViewer: mocks.askViewer,
		refreshCounts: mocks.refreshCounts,
	};
});
vi.mock("./lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("./components/AccountMenu.vue", () => ({ default: { render: () => null } }));
vi.mock("./components/SettingsModal.vue", async () => {
	const { defineComponent, h } = await import("vue");
	// __esModule: defineAsyncComponent then takes the default export as the component.
	return {
		__esModule: true,
		default: defineComponent({
			props: { open: Boolean },
			emits: ["update:open"],
			setup:
				(props, { emit }) =>
				() =>
					h("aside", { "data-settings": String(props.open), onClick: () => emit("update:open", false) }),
		}),
	};
});
vi.mock("./components/NoAccess.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { email: String, teams: Boolean },
			setup: (props) => () => h("article", { "data-no-access": props.teams ? "teams" : "admins" }, props.email),
		}),
	};
});

const viewerOf = (adminScope: "org" | "team" | null): Viewer => ({ user: { id: "u1", name: "Ana", email: "ana@example.org", adminScope } }) as unknown as Viewer;

/** Unmounts what a test left mounted, so its listener and timer go. */
const unmounts: (() => void)[] = [];
function mountApp() {
	const wrapper = mount(App);
	unmounts.push(() => wrapper.unmount());
	return wrapper;
}
type Wrapper = ReturnType<typeof mountApp>;
const stubs = (wrapper: Wrapper, name: string) => wrapper.findAll(`[data-stub="${name}"]`);
const navLabels = (wrapper: Wrapper, name: string) => stubs(wrapper, name).map((item) => item.attributes("data-label"));

beforeEach(() => {
	mocks.route.path = "/";
});
afterEach(() => {
	for (const unmount of unmounts.splice(0)) unmount();
	vi.useRealTimers();
	vi.resetAllMocks();
	viewer.value = undefined;
	viewerError.value = false;
	isMobile.value = false;
	settingsOpen.value = false;
	Object.assign(counts, { pendingRequests: 0, invited: 0 });
});

describe("App", () => {
	it("waits for the viewer, and asks again when back online", () => {
		const wrapper = mountApp();
		expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true);
		dispatchEvent(new Event("online"));
		expect(mocks.askViewer).toHaveBeenCalledTimes(1);

		viewer.value = viewerOf("org");
		dispatchEvent(new Event("online"));
		expect(mocks.askViewer).toHaveBeenCalledTimes(1);
	});

	it("says it can't reach Ponder, and tries again", async () => {
		viewerError.value = true;
		const wrapper = mountApp();
		expect(wrapper.get('[role="alert"]').text()).toContain("Can't reach Ponder");
		await wrapper.get('[data-button="Try again"]').trigger("click");
		expect(mocks.askViewer).toHaveBeenCalled();
	});

	it("stops listening for online once unmounted", () => {
		mountApp();
		for (const unmount of unmounts.splice(0)) unmount();
		dispatchEvent(new Event("online"));
		expect(mocks.askViewer).not.toHaveBeenCalled();
	});

	it("shows NoAccess to someone who is no admin", () => {
		viewer.value = viewerOf(null);
		const wrapper = mountApp();
		expect(wrapper.get("[data-no-access]").attributes("data-no-access")).toBe("admins");
		expect(wrapper.get("[data-no-access]").text()).toBe("ana@example.org");
		expect(mocks.refreshCounts).not.toHaveBeenCalled();
	});

	it("gives a team admin only Teams, starting there", async () => {
		viewer.value = viewerOf("team");
		const wrapper = mountApp();
		expect(mocks.replace).toHaveBeenCalledWith("/teams");
		expect(navLabels(wrapper, "SidebarItem")).toEqual(["Teams", "Back to chat"]);
		expect(wrapper.find('[data-stub="RouterView"]').exists()).toBe(false);

		mocks.route.path = "/teams/t1";
		await nextTick();
		expect(wrapper.find('[data-stub="RouterView"]').exists()).toBe(true);

		mocks.route.path = "/people";
		await nextTick();
		expect(wrapper.get("[data-no-access]").attributes("data-no-access")).toBe("teams");
		expect(mocks.refreshCounts).not.toHaveBeenCalled();
	});

	it("gives a team admin on a phone Teams and the chat in the tab bar", async () => {
		viewer.value = viewerOf("team");
		isMobile.value = true;
		mocks.route.path = "/teams";
		const wrapper = mountApp();
		expect(stubs(wrapper, "MobileShell")).toHaveLength(1);
		expect(navLabels(wrapper, "MobileNavItem")).toEqual(["Teams", "Chat"]);
		expect(wrapper.find('[data-stub="RouterView"]').exists()).toBe(true);

		mocks.route.path = "/skills";
		await nextTick();
		expect(wrapper.get("[data-no-access]").attributes("data-no-access")).toBe("teams");
	});

	it("gives an org admin every page with the counts, throttled on route changes, paused when hidden, and refreshed every minute", async () => {
		vi.useFakeTimers();
		viewer.value = viewerOf("org");
		Object.assign(counts, { pendingRequests: 3, invited: 2 });
		const wrapper = mountApp();
		expect(navLabels(wrapper, "SidebarItem")).toEqual(["Overview", "Requests", "Users", "Teams", "Skills", "Tools", "Workspaces", "Activity", "Back to chat"]);
		expect(wrapper.find('[data-stub="Badge"]').exists()).toBe(true);
		expect(wrapper.text()).toContain("2 invited");
		expect(mocks.refreshCounts).toHaveBeenCalledTimes(1);

		// Within the 15s TTL, a quick page switch reuses the fresh counts.
		mocks.route.path = "/requests";
		await nextTick();
		expect(mocks.refreshCounts).toHaveBeenCalledTimes(1);

		// After the 15s TTL, a page switch refreshes counts again.
		vi.advanceTimersByTime(15_000);
		mocks.route.path = "/people";
		await nextTick();
		expect(mocks.refreshCounts).toHaveBeenCalledTimes(2);

		vi.advanceTimersByTime(60_000);
		expect(mocks.refreshCounts).toHaveBeenCalledTimes(3);

		// Hidden tabs pause the minute timer and catch up on visibilitychange.
		let hidden = true;
		Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
		try {
			vi.advanceTimersByTime(60_000);
			expect(mocks.refreshCounts).toHaveBeenCalledTimes(3);
			hidden = false;
			document.dispatchEvent(new Event("visibilitychange"));
			expect(mocks.refreshCounts).toHaveBeenCalledTimes(4);
		} finally {
			Reflect.deleteProperty(document, "hidden");
		}

		await vi.waitFor(() => expect(wrapper.find("[data-settings]").exists()).toBe(true));
		settingsOpen.value = true;
		await nextTick();
		expect(wrapper.get("[data-settings]").attributes("data-settings")).toBe("true");
		await wrapper.get("[data-settings]").trigger("click");
		expect(settingsOpen.value).toBe(false);
	});

	it("does not refresh counts every minute for a team admin, and stops once unmounted", () => {
		vi.useFakeTimers();
		viewer.value = viewerOf("team");
		const wrapper = mountApp();
		vi.advanceTimersByTime(60_000);
		expect(mocks.refreshCounts).not.toHaveBeenCalled();

		viewer.value = viewerOf("org");
		for (const unmount of unmounts.splice(0)) unmount();
		vi.advanceTimersByTime(60_000);
		expect(mocks.refreshCounts).not.toHaveBeenCalled();
	});

	it("gives an org admin on a phone the tab bar, with More holding the rest", async () => {
		viewer.value = viewerOf("org");
		isMobile.value = true;
		Object.assign(counts, { pendingRequests: 4, invited: 0 });
		mocks.route.path = "/activity";
		const wrapper = mountApp();
		await flushPromises();
		expect(navLabels(wrapper, "MobileNavItem")).toEqual(["Overview", "Requests", "Users", "Skills", "More"]);
		const more = stubs(wrapper, "MobileNavItem").at(-1);
		expect(more?.attributes("data-active")).toBe("true");
		expect(wrapper.find('[data-stub="Badge"]').exists()).toBe(true);
	});
});
