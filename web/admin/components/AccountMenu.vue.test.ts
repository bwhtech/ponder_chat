// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayName } from "../../../shared/display-name";
import type { Viewer } from "../api";
import { isMobile } from "../lib/viewport";
import { settingsOpen, viewer } from "../store";
import AccountMenu from "./AccountMenu.vue";

type MenuItem = { label: string; onClick?: () => void };

const mocks = vi.hoisted(() => ({
	push: vi.fn((_path: string) => Promise.resolve()),
	signOut: vi.fn(() => Promise.resolve()),
	assign: vi.fn((_url: string) => undefined),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const items = (list: unknown) =>
		(list as MenuItem[]).map((item) => h("button", { type: "button", "data-item": item.label, onClick: () => item.onClick?.() }, item.label));
	const Dropdown = defineComponent({
		props: { options: Array },
		setup(props, { slots }) {
			return () => h("div", { "data-menu": "dropdown" }, [slots.default?.(), items(props.options)]);
		},
	});
	const SidebarHeader = defineComponent({
		props: { title: String, subtitle: String, menuItems: Array },
		setup(props) {
			return () => h("header", { "data-menu": "header", "data-title": props.title, "data-subtitle": props.subtitle }, items(props.menuItems));
		},
	});
	const Avatar = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("b", props.label);
		},
	});
	return { Avatar, Dropdown, SidebarHeader };
});
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("../../account", () => ({ signOut: mocks.signOut }));
vi.mock("../../theme-menu", () => ({ useThemeMenu: () => () => ({ label: "Theme" }) }));
vi.mock("../../BrandLogo.vue", () => ({ default: { render: () => null } }));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../store", async () => {
	const { computed, ref } = await import("vue");
	const viewer = ref<{ user: { adminScope: string | null } } | null | undefined>(undefined);
	return { viewer, scope: computed(() => viewer.value?.user.adminScope ?? null), settingsOpen: ref(false) };
});

const viewerOf = (adminScope: "org" | "team" | null, name = "Ana Lima"): Viewer =>
	({ user: { id: "u1", name, email: "ana@example.org", adminScope } }) as unknown as Viewer;

const mountMenu = (compact = false) => mount(AccountMenu, { props: { compact } });
const labels = (wrapper: ReturnType<typeof mountMenu>) => wrapper.findAll("[data-item]").map((item) => item.text());

beforeEach(() => {
	vi.stubGlobal("location", { assign: mocks.assign });
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
	viewer.value = undefined;
	isMobile.value = false;
	settingsOpen.value = false;
});

describe("AccountMenu", () => {
	it("is the sidebar header with the admin's name, and opens the settings dialog", async () => {
		viewer.value = viewerOf("org");
		const wrapper = mountMenu();
		expect(wrapper.get("header").attributes("data-title")).toBe("Ponder Admin");
		expect(wrapper.get("header").attributes("data-subtitle")).toBe("Ana Lima");
		expect(labels(wrapper)).toEqual(["Settings", "Back to chat", "Theme", "Sign out"]);

		await wrapper.get('[data-item="Settings"]').trigger("click");
		expect(settingsOpen.value).toBe(true);
		expect(mocks.push).not.toHaveBeenCalled();
	});

	it("on a phone, has Settings, Workspaces and Activity as pages", async () => {
		viewer.value = viewerOf("org");
		isMobile.value = true;
		const wrapper = mountMenu(true);
		expect(wrapper.get("button").attributes("aria-label")).toBe("Account menu, Ana Lima");
		expect(labels(wrapper)).toEqual(["Settings", "Workspaces", "Activity", "Back to chat", "Theme", "Sign out"]);

		await wrapper.get('[data-item="Settings"]').trigger("click");
		await wrapper.get('[data-item="Workspaces"]').trigger("click");
		await wrapper.get('[data-item="Activity"]').trigger("click");
		expect(mocks.push.mock.calls).toEqual([["/settings"], ["/workspaces"], ["/activity"]]);
		expect(settingsOpen.value).toBe(false);
	});

	it("gives a team admin only the way back, the theme and sign out", async () => {
		viewer.value = viewerOf("team");
		isMobile.value = true;
		const wrapper = mountMenu();
		expect(labels(wrapper)).toEqual(["Back to chat", "Theme", "Sign out"]);

		await wrapper.get('[data-item="Back to chat"]').trigger("click");
		expect(mocks.assign).toHaveBeenCalledWith("/");
		await wrapper.get('[data-item="Sign out"]').trigger("click");
		expect(mocks.signOut).toHaveBeenCalled();
	});

	it("names the admin from their email without a name, and by nothing while signed out", () => {
		viewer.value = viewerOf("org", "");
		expect(mountMenu().get("header").attributes("data-subtitle")).toBe(displayName("", "ana@example.org"));
		viewer.value = null;
		expect(mountMenu().get("header").attributes("data-subtitle")).toBe("");
	});
});
