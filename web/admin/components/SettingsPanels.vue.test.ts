// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import BrandingPanel from "./BrandingPanel.vue";
import GeneralPanel from "./GeneralPanel.vue";
import SignInPanel from "./SignInPanel.vue";

const mocks = vi.hoisted(() => ({
	form: { loadError: "", saving: false, canSave: false, save: (): void => undefined },
	save: vi.fn(() => undefined),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		ScrollArea: defineComponent({ setup: (_, { slots }) => () => h("div", { "data-scroll": "" }, slots.default?.()) }),
		Button: defineComponent({
			props: { label: String, disabled: Boolean, loading: Boolean },
			setup(props) {
				return () => h("button", { type: "button", "data-disabled": String(props.disabled), "data-loading": String(props.loading) }, props.label);
			},
		}),
	};
});
vi.mock("../lib/settings-form", () => ({ useSettingsForm: () => mocks.form }));
vi.mock("./GeneralSettings.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return { default: defineComponent({ props: { form: Object }, setup: (props) => () => h("p", { "data-general": "" }, String(props.form === mocks.form)) }) };
});
vi.mock("./BrandingSettings.vue", () => ({ default: { render: () => "Branding settings" } }));
vi.mock("./SignInSettings.vue", () => ({ default: { render: () => "Sign-in settings" } }));

afterEach(() => {
	mocks.form = { loadError: "", saving: false, canSave: false, save: (): void => undefined };
	vi.resetAllMocks();
});

describe("GeneralPanel", () => {
	it("has a Save that waits for a change, and the settings of its form", () => {
		mocks.form = reactive({ loadError: "", saving: false, canSave: false, save: mocks.save });
		const wrapper = mount(GeneralPanel);
		expect(wrapper.get("h2").text()).toBe("General");
		expect(wrapper.get("button").attributes("data-disabled")).toBe("true");
		expect(wrapper.get("[data-general]").text()).toBe("true");
	});

	it("saves the form", async () => {
		mocks.form = reactive({ loadError: "", saving: true, canSave: true, save: mocks.save });
		const wrapper = mount(GeneralPanel);
		expect(wrapper.get("button").attributes("data-disabled")).toBe("false");
		expect(wrapper.get("button").attributes("data-loading")).toBe("true");
		await wrapper.get("button").trigger("click");
		expect(mocks.save).toHaveBeenCalled();
	});

	it("has no Save when the settings could not load", () => {
		mocks.form = reactive({ loadError: "The server is down.", saving: false, canSave: false, save: mocks.save });
		expect(mount(GeneralPanel).find("button").exists()).toBe(false);
	});
});

describe("BrandingPanel and SignInPanel", () => {
	it("each have their title and settings, with no Save", () => {
		const branding = mount(BrandingPanel);
		expect(branding.get("h2").text()).toBe("Branding");
		expect(branding.get("[data-scroll]").text()).toBe("Branding settings");
		expect(branding.find("button").exists()).toBe(false);

		const signIn = mount(SignInPanel);
		expect(signIn.get("h2").text()).toBe("Sign-in");
		expect(signIn.get("[data-scroll]").text()).toBe("Sign-in settings");
	});
});
