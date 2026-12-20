// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import DashboardPlaceholder from "./DashboardPlaceholder.vue";

describe("DashboardPlaceholder", () => {
	// Shell.vue gives the loading component the page's props and slots: on a phone, the Chats button must not wait for the page's code.
	it("shows the Shell's button at the start of its header, and none of the page's props", () => {
		const wrapper = mount(DashboardPlaceholder, {
			attrs: { workspaceKey: "sales", dashboardKey: "board" },
			slots: { start: () => h("button", { type: "button", "aria-label": "Chats" }) },
		});
		expect(wrapper.find('[data-slot="chat-header"] button[aria-label="Chats"]').exists()).toBe(true);
		expect(wrapper.find('[data-slot="dashboard-placeholder"]').attributes("workspace-key")).toBeUndefined();
		expect(wrapper.find('[role="status"]').text()).toBe("Opening dashboard…");
	});
});
