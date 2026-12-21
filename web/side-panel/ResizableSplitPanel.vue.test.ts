// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import ResizableSplitPanel from "./ResizableSplitPanel.vue";

let isDesktop = true;
let resized: (() => void) | undefined;

class FakeResizeObserver {
	constructor(private callback: ResizeObserverCallback) {}
	observe() {
		resized = () => this.callback([], this as unknown as ResizeObserver);
	}
	disconnect() {
		resized = undefined;
	}
	unobserve() {}
}

beforeEach(() => {
	isDesktop = true;
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	vi.stubGlobal("matchMedia", () => ({
		get matches() {
			return isDesktop;
		},
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	}));
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("ResizableSplitPanel", () => {
	it("puts the panel beside the main pane on a wide screen, and over it (main inert) on a narrow one", async () => {
		const wrapper = mount(ResizableSplitPanel, {
			props: { open: false, mainId: "main", panelId: "side", defaultWidth: 420, minWidth: 380, maxWidth: 720, resizeLabel: "Resize panel" },
			slots: {
				main: "<div data-test='main'>Main</div>",
				panel: "<aside data-test='panel'>Panel</aside>",
			},
			attachTo: document.body,
		});

		expect(wrapper.find("[data-test='main']").exists()).toBe(true);
		expect(document.body.querySelector("[data-test='panel']")).toBeNull();
		expect(wrapper.get("[data-slot='split-resize-handle']").isVisible()).toBe(false);

		await wrapper.setProps({ open: true });
		await nextTick();
		const panel = document.body.querySelector("[data-test='panel']");
		expect(panel?.closest("[data-panel-id='side']")).not.toBeNull();
		expect(wrapper.get("[data-slot='split-resize-handle']").attributes("aria-label")).toBe("Resize panel");
		expect(wrapper.get("[data-slot='split-resize-handle']").isVisible()).toBe(true);
		expect(wrapper.emitted("coveredChange")?.at(-1)).toEqual([false]);

		isDesktop = false;
		resized?.();
		await flushPromises();
		const overlay = document.body.querySelector("[data-test='panel']");
		expect(overlay).not.toBeNull();
		// Out of the split's panel: the panel's own fixed positioning covers the page.
		expect(overlay?.closest("[data-panel]")).toBeNull();
		expect(wrapper.get("[data-test='main']").element.closest("[inert]")).not.toBeNull();
		expect(wrapper.emitted("coveredChange")?.at(-1)).toEqual([true]);

		await wrapper.setProps({ open: false });
		await nextTick();
		expect(document.body.querySelector("[data-test='panel']")).toBeNull();
		expect(wrapper.get("[data-test='main']").element.closest("[inert]")).toBeNull();
		expect(wrapper.emitted("coveredChange")?.at(-1)).toEqual([false]);

		wrapper.unmount();
	});
});
