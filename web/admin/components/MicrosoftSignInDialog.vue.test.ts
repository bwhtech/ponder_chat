// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MicrosoftSignIn, SignInData } from "../api";
import { isMobile } from "../lib/viewport";
import MicrosoftSignInDialog from "./MicrosoftSignInDialog.vue";

const MICROSOFT: MicrosoftSignIn = {
	enabled: true,
	tenantId: "t",
	clientId: "c",
	signUps: "invited",
	allowedDomains: ["example.org"],
	hasSecret: true,
	secretUnreadable: false,
	updatedAt: null,
};
const SAVED: Pick<SignInData, "microsoft" | "email"> = { microsoft: MICROSOFT, email: { enabled: true, signedInWithMicrosoft: false } };

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const frame = (kind: string) =>
		defineComponent({
			props: { open: Boolean, title: String, size: String },
			emits: ["update:open"],
			setup(props, { emit, slots }) {
				// The dismiss button stands for Escape, a click outside or a swipe down.
				const dismiss = () => h("button", { type: "button", "data-dismiss": "", onClick: () => emit("update:open", false) });
				return () => (props.open ? h("section", { "data-frame": kind, "data-title": props.title }, [slots.default?.(), dismiss()]) : null);
			},
		});
	return { BottomSheet: frame("sheet"), Dialog: frame("dialog") };
});
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("./MicrosoftSignInForm.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { microsoft: Object, redirectUris: Array, turningOn: Boolean },
			emits: ["saved", "cancel"],
			setup(props, { emit }) {
				return () =>
					h("form", { "data-turning-on": String(props.turningOn), "data-uris": (props.redirectUris ?? []).join(" ") }, [
						h("button", { type: "button", "data-act": "save", onClick: () => emit("saved", SAVED) }),
						h("button", { type: "button", "data-act": "cancel", onClick: () => emit("cancel") }),
					]);
			},
		}),
	};
});

function mountDialog() {
	return mount(MicrosoftSignInDialog, { props: { open: true, microsoft: MICROSOFT, redirectUris: ["https://a.example/cb"], turningOn: true } });
}

afterEach(() => {
	isMobile.value = false;
});

describe("MicrosoftSignInDialog", () => {
	it("is a dialog on wider screens, and passes the settings to the form", () => {
		const wrapper = mountDialog();
		expect(wrapper.get("section").attributes("data-frame")).toBe("dialog");
		expect(wrapper.get("section").attributes("data-title")).toBe("Sign in with Microsoft");
		expect(wrapper.get("form").attributes("data-turning-on")).toBe("true");
		expect(wrapper.get("form").attributes("data-uris")).toBe("https://a.example/cb");
	});

	it("emits what the form saved, and closes", async () => {
		const wrapper = mountDialog();
		await wrapper.get('[data-act="save"]').trigger("click");
		expect(wrapper.emitted("saved")).toEqual([[SAVED]]);
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(wrapper.find("section").exists()).toBe(false);
	});

	it("is a bottom sheet on a phone, and closes on the form's Cancel", async () => {
		isMobile.value = true;
		const wrapper = mountDialog();
		expect(wrapper.get("section").attributes("data-frame")).toBe("sheet");
		await wrapper.get('[data-act="cancel"]').trigger("click");
		expect(wrapper.emitted("saved")).toBeUndefined();
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes on the form's Cancel on wider screens", async () => {
		const wrapper = mountDialog();
		await wrapper.get('[data-act="cancel"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it.each([false, true])("closes when dismissed (on a phone: %s)", async (phone) => {
		isMobile.value = phone;
		const wrapper = mountDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(wrapper.find("section").exists()).toBe(false);
	});
});
