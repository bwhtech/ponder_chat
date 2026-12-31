// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, inject } from "vue";
import { SETTINGS_DIRTY_KEY } from "../lib/settings-guard";
import { settingsTab } from "../store";
import SettingsModal from "./SettingsModal.vue";

type Guard = (to: { fullPath: string }, from: { fullPath: string }) => Promise<boolean> | boolean;

const mocks = vi.hoisted(() => ({
	guards: [] as Guard[],
	confirm: vi.fn<(opts: { onConfirm?: () => void; onCancel?: () => void }) => void>(),
}));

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
							h("button", { type: "button", "data-act": "email", onClick: () => emit("update:tab", "email") }),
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
		dialog: { confirm: mocks.confirm },
		SettingsDialog,
		SettingsContent: pass("div"),
		SettingsNavGroup: pass("nav"),
		SettingsNavItem: pass("a"),
		SettingsPanel: pass("article"),
		SettingsSidebar: pass("aside"),
	};
});
vi.mock("vue-router", () => ({
	useRouter: () => ({
		beforeEach: (guard: Guard) => {
			mocks.guards.push(guard);
			return () => {
				const idx = mocks.guards.indexOf(guard);
				if (idx >= 0) mocks.guards.splice(idx, 1);
			};
		},
	}),
}));
vi.mock("./GeneralPanel.vue", () => ({ default: { render: () => "General panel" } }));
vi.mock("./BrandingPanel.vue", () => ({ default: { render: () => "Branding panel" } }));
vi.mock("./SignInPanel.vue", () => ({ default: { render: () => "Sign-in panel" } }));
vi.mock("./EmailPanel.vue", () => ({
	default: defineComponent({
		setup() {
			const setDirty = inject(SETTINGS_DIRTY_KEY, null);
			return () => h("div", ["Email panel", h("button", { type: "button", "data-act": "mark-dirty", onClick: () => setDirty?.("email", true) })]);
		},
	}),
}));

afterEach(() => {
	mocks.guards.length = 0;
	settingsTab.value = "general";
	vi.clearAllMocks();
});

function mountModal() {
	// Controlled, as by App.vue's v-model: the closes are read from the emits.
	return mount(SettingsModal, { props: { open: true, "onUpdate:open": () => undefined } });
}

describe("SettingsModal", () => {
	it("has the General, Branding, Sign-in and Email tabs, on General first", () => {
		const wrapper = mountModal();
		expect(wrapper.get("dialog").attributes("data-tab")).toBe("general");
		expect(wrapper.findAll("a").map((item) => item.text())).toEqual(["General", "Branding", "Sign-in", "Email"]);
		expect(wrapper.findAll("article").map((panel) => panel.text())).toEqual(["General panel", "Branding panel", "Sign-in panel", "Email panel"]);
	});

	it("opens on the tab another page asked for", () => {
		settingsTab.value = "email";
		expect(mountModal().get("dialog").attributes("data-tab")).toBe("email");
	});

	it("closes on its Close button", async () => {
		const wrapper = mountModal();
		await wrapper.get('button[aria-label="Close settings"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes cleanly when navigating to another page without unsaved changes", async () => {
		const wrapper = mountModal();
		expect(mocks.guards).toHaveLength(1);
		const allowed = await mocks.guards[0]!({ fullPath: "/people/u1" }, { fullPath: "/" });
		expect(allowed).toBe(true);
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		wrapper.unmount();
		expect(mocks.guards).toHaveLength(0);
	});

	it("prevents route navigation when canceling discard on a dirty tab, and allows it on confirm", async () => {
		const wrapper = mountModal();
		await wrapper.get('[data-act="email"]').trigger("click");
		await wrapper.get('[data-act="mark-dirty"]').trigger("click");

		mocks.confirm.mockImplementationOnce((opts) => opts.onCancel?.());
		const blocked = await mocks.guards[0]!({ fullPath: "/people/u1" }, { fullPath: "/" });
		await flushPromises();
		expect(blocked).toBe(false);
		expect(wrapper.emitted("update:open")).toBeUndefined();

		mocks.confirm.mockImplementationOnce((opts) => opts.onConfirm?.());
		const allowed = await mocks.guards[0]!({ fullPath: "/people/u1" }, { fullPath: "/" });
		await flushPromises();
		expect(allowed).toBe(true);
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
