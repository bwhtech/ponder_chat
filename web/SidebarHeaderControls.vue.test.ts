// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";
import SidebarHeaderControls from "./SidebarHeaderControls.vue";
import { setSidebarCollapsed, sidebarCollapsed, sidebarToggleCount } from "./sidebar";

vi.mock("frappe-ui", () => ({
	Button: {
		name: "Button",
		props: { variant: String, icon: String },
		emits: ["click"],
		setup:
			(_props: unknown, { emit, attrs }: { emit: (event: string, ...args: unknown[]) => void; attrs: Record<string, unknown> }) =>
			() =>
				h("button", { ...attrs, type: "button", onClick: (event: MouseEvent) => emit("click", event) }),
	},
	Tooltip: {
		name: "Tooltip",
		props: { text: String },
		setup:
			(_props: unknown, { slots }: { slots: { default?: () => unknown } }) =>
			() =>
				slots.default?.(),
	},
}));

describe("SidebarHeaderControls", () => {
	beforeEach(() => {
		localStorage.clear();
		sidebarCollapsed.value = false;
		sidebarToggleCount.value = 0;
	});

	it("stays hidden when expanded and reveals Open sidebar and New chat on collapse", async () => {
		const wrapper = mount(SidebarHeaderControls);
		const root = wrapper.get('[data-slot="sidebar-header-controls"]');
		expect(root.attributes("data-state")).toBe("hidden");
		expect(root.attributes("aria-hidden")).toBe("true");
		expect(root.attributes("inert")).toBeDefined();

		setSidebarCollapsed(true);
		await nextTick();
		expect(root.attributes("data-state")).toBe("visible");
		expect(root.attributes("aria-hidden")).toBeUndefined();
		expect(root.attributes("inert")).toBeUndefined();
		expect(root.attributes("data-instant")).toBeUndefined();

		await wrapper.get('[data-slot="sidebar-collapsed-new-chat"]').trigger("click");
		expect(wrapper.emitted("newChat")).toHaveLength(1);

		await wrapper.get('[data-slot="sidebar-expand"]').trigger("click");
		await nextTick();
		expect(sidebarCollapsed.value).toBe(false);
		expect(root.attributes("data-state")).toBe("hidden");

		setSidebarCollapsed(true, { instant: true });
		await nextTick();
		expect(root.attributes("data-instant")).toBe("true");

		wrapper.unmount();
	});

	it("marks flush mode for full-width headers", () => {
		const wrapper = mount(SidebarHeaderControls, { props: { flush: true } });
		expect(wrapper.get('[data-slot="sidebar-header-controls"]').attributes("data-flush")).toBe("true");
		wrapper.unmount();
	});
});
