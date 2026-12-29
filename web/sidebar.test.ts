// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { SIDEBAR_STORAGE_KEY, setSidebarCollapsed, sidebarCollapsed, sidebarShortcutLabel, sidebarToggleCount, toggleSidebar, useSidebarShortcut } from "./sidebar";

describe("sidebar state and shortcut", () => {
	beforeEach(() => {
		localStorage.clear();
		sidebarCollapsed.value = false;
		sidebarToggleCount.value = 0;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("persists collapsed state and ignores redundant writes", () => {
		setSidebarCollapsed(false);
		expect(sidebarToggleCount.value).toBe(0);

		setSidebarCollapsed(true);
		expect(sidebarCollapsed.value).toBe(true);
		expect(sidebarToggleCount.value).toBe(1);
		expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("1");

		toggleSidebar();
		expect(sidebarCollapsed.value).toBe(false);
		expect(sidebarToggleCount.value).toBe(2);
		expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("0");
	});

	it("keeps working when localStorage throws", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		setSidebarCollapsed(true);
		expect(sidebarCollapsed.value).toBe(true);
	});

	it("formats the shortcut label for macOS and other platforms", () => {
		const original = navigator.userAgent;
		Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", configurable: true });
		expect(sidebarShortcutLabel()).toBe("⌘B");
		Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (X11; Linux x86_64)", configurable: true });
		expect(sidebarShortcutLabel()).toBe("Ctrl+B");
		Object.defineProperty(navigator, "userAgent", { value: original, configurable: true });
	});

	it("toggles on Cmd/Ctrl+B only when enabled and cleans up on unmount", () => {
		let enabled = true;
		const Host = defineComponent({
			setup() {
				useSidebarShortcut(() => enabled);
				return () => null;
			},
		});
		const wrapper = mount(Host);

		const plain = new KeyboardEvent("keydown", { code: "KeyB", cancelable: true });
		dispatchEvent(plain);
		expect(sidebarCollapsed.value).toBe(false);
		expect(plain.defaultPrevented).toBe(false);

		const shifted = new KeyboardEvent("keydown", { code: "KeyB", metaKey: true, shiftKey: true, cancelable: true });
		dispatchEvent(shifted);
		expect(sidebarCollapsed.value).toBe(false);

		const cmdB = new KeyboardEvent("keydown", { code: "KeyB", metaKey: true, cancelable: true });
		dispatchEvent(cmdB);
		expect(sidebarCollapsed.value).toBe(true);
		expect(cmdB.defaultPrevented).toBe(true);

		enabled = false;
		dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", ctrlKey: true, cancelable: true }));
		expect(sidebarCollapsed.value).toBe(true);

		enabled = true;
		wrapper.unmount();
		dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", ctrlKey: true, cancelable: true }));
		expect(sidebarCollapsed.value).toBe(true);
	});
});
