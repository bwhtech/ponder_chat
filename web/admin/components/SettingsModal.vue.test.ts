// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import SettingsModal from "./SettingsModal.vue";

const mocks = vi.hoisted(() => ({ route: { fullPath: "/" } }));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const pass = (tag: string) =>
		defineComponent({
			inheritAttrs: false,
			setup(_, { slots, attrs }) {
				return () => h(tag, { "data-value": typeof attrs.value === "string" ? attrs.value : undefined }, [slots.prefix?.(), slots.default?.()]);
			},
		});
	const SettingsDialog = defineComponent({
		props: { open: Boolean, tab: String },
		emits: ["update:open", "update:tab"],
		setup(props, { emit, slots }) {
			return () =>
				props.open
					? h("dialog", { open: true, "data-tab": props.tab }, [
							slots.default?.(),
							h("button", { type: "button", "data-act": "branding", onClick: () => emit("update:tab", "branding") }),
							h("button", { type: "button", "data-act": "dismiss", onClick: () => emit("update:open", false) }),
						])
					: null;
		},
	});
	const Button = defineComponent({
		setup(_, { attrs }) {
			return () => h("button", { type: "button", "aria-label": attrs["aria-label"] });
		},
	});
	return {
		Button,
		SettingsDialog,
		SettingsContent: pass("div"),
		SettingsNavGroup: pass("nav"),
		SettingsNavItem: pass("a"),
		SettingsPanel: pass("article"),
		SettingsSidebar: pass("aside"),
	};
});
vi.mock("vue-router", async () => {
	const { reactive } = await import("vue");
	mocks.route = reactive({ fullPath: "/" });
	return { useRoute: () => mocks.route };
});
vi.mock("./GeneralPanel.vue", () => ({ default: { render: () => "General panel" } }));
vi.mock("./BrandingPanel.vue", () => ({ default: { render: () => "Branding panel" } }));
vi.mock("./SignInPanel.vue", () => ({ default: { render: () => "Sign-in panel" } }));

function mountModal() {
	// Controlled, as by App.vue's v-model: the closes are read from the emits.
	return mount(SettingsModal, { props: { open: true, "onUpdate:open": () => undefined } });
}

describe("SettingsModal", () => {
	it("has the General, Branding and Sign-in tabs, on General first", () => {
		const wrapper = mountModal();
		expect(wrapper.get("dialog").attributes("data-tab")).toBe("general");
		expect(wrapper.findAll("a").map((item) => item.text())).toEqual(["General", "Branding", "Sign-in"]);
		expect(wrapper.findAll("article").map((panel) => panel.text())).toEqual(["General panel", "Branding panel", "Sign-in panel"]);
	});

	it("closes on its Close button", async () => {
		const wrapper = mountModal();
		await wrapper.get('button[aria-label="Close settings"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when a link inside goes to another page", async () => {
		const wrapper = mountModal();
		mocks.route.fullPath = "/people/u1";
		await nextTick();
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("goes to the tab picked, and closes when dismissed", async () => {
		const wrapper = mountModal();
		await wrapper.get('[data-act="branding"]').trigger("click");
		expect(wrapper.get("dialog").attributes("data-tab")).toBe("branding");
		await wrapper.get('[data-act="dismiss"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
