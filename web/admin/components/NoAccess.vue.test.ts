// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import NoAccess from "./NoAccess.vue";
import PrivacyNote from "./PrivacyNote.vue";

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		Button: defineComponent({
			props: { label: String, route: String },
			setup(props) {
				return () => h("button", { type: "button", "data-route": props.route }, props.label);
			},
		}),
	};
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("NoAccess", () => {
	it("tells someone without the admin role, and takes them back to the chat", async () => {
		const assign = vi.fn((_url: string) => undefined);
		vi.stubGlobal("location", { assign });
		const wrapper = mount(NoAccess, { props: { email: "ana@example.org" } });
		expect(wrapper.get("h1").text()).toBe("This page is for admins");
		expect(wrapper.text()).toContain("You're signed in as ana@example.org, which doesn't have the admin role.");
		await wrapper.get("button").trigger("click");
		expect(assign).toHaveBeenCalledWith("/");
	});

	it("sends a team admin to their teams", () => {
		const wrapper = mount(NoAccess, { props: { email: "bo@example.org", teams: true } });
		expect(wrapper.get("h1").text()).toBe("This page is for org admins");
		expect(wrapper.text()).toContain("You're signed in as bo@example.org, a team admin.");
		expect(wrapper.get("button").attributes("data-route")).toBe("/teams");
		expect(wrapper.get("button").text()).toBe("Your teams");
	});
});

describe("PrivacyNote", () => {
	it("is a footnote with a lock", () => {
		const wrapper = mount(PrivacyNote, { slots: { default: "Admins never see chats." } });
		expect(wrapper.get("p").text()).toBe("Admins never see chats.");
		expect(wrapper.get(".lucide-lock").attributes("aria-hidden")).toBe("true");
	});
});
