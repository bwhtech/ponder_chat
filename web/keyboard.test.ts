// @vitest-environment happy-dom
/**
 * The part of the screen the shell takes while a phone's keyboard is up (keyboard.ts): on iOS
 * Safari, the visible part above the keyboard; nothing on a computer, on Android (where the
 * keyboard shrinks the page itself), for the browser's own toolbar, or while zoomed in.
 */
import { mount } from "@vue/test-utils";
import { afterEach, assert, describe, expect, it } from "vitest";
import { defineComponent } from "vue";
import { keyboardFrame, useKeyboardFrame, type Frame } from "./keyboard.ts";

describe("keyboardFrame", () => {
	it("is the visible part above the keyboard on iOS Safari, where the page keeps its height", () => {
		assert.deepEqual(keyboardFrame({ height: 408.5, offsetTop: 112.25, scale: 1, pageHeight: 750 }), { height: 409, top: 112 });
	});

	it("is null when the page is as tall as what shows: a computer, or Android, where the keyboard shrinks the page", () => {
		assert.isNull(keyboardFrame({ height: 900, offsetTop: 0, scale: 1, pageHeight: 900 }));
		assert.isNull(keyboardFrame({ height: 420, offsetTop: 0, scale: 1, pageHeight: 420 }));
	});

	it("is null for the browser's toolbar coming and going, which 100dvh already follows", () => {
		assert.isNull(keyboardFrame({ height: 700, offsetTop: 0, scale: 1, pageHeight: 750 }));
		assert.isNull(keyboardFrame({ height: 800, offsetTop: 0, scale: 1, pageHeight: 750 }));
	});

	it("is null while the person zooms in, so pinch-zoom works as it always does", () => {
		assert.isNull(keyboardFrame({ height: 375, offsetTop: 200, scale: 2, pageHeight: 750 }));
	});
});

class FakeVisualViewport extends EventTarget {
	height = 800;
	offsetTop = 0;
	scale = 1;
}

describe("useKeyboardFrame", () => {
	const originalViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
	const originalClientHeight = Object.getOwnPropertyDescriptor(document.documentElement, "clientHeight");

	afterEach(() => {
		if (originalViewport) Object.defineProperty(window, "visualViewport", originalViewport);
		else Reflect.deleteProperty(window, "visualViewport");
		if (originalClientHeight) Object.defineProperty(document.documentElement, "clientHeight", originalClientHeight);
		else Reflect.deleteProperty(document.documentElement, "clientHeight");
	});

	it("tracks visualViewport resize and scroll and removes listeners on unmount", () => {
		const viewport = new FakeVisualViewport();
		viewport.height = 420;
		viewport.offsetTop = 40;
		Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 });

		let frameRef: { value: Frame | null } | undefined;
		const Host = defineComponent({
			setup() {
				frameRef = useKeyboardFrame();
				return () => null;
			},
		});

		const wrapper = mount(Host);
		expect(frameRef?.value).toEqual({ height: 420, top: 40 });

		// Unchanged metrics do not replace the frame object.
		const sameRef = frameRef?.value;
		viewport.dispatchEvent(new Event("resize"));
		expect(frameRef?.value).toBe(sameRef);

		// Scrolling updates offsetTop.
		viewport.offsetTop = 75;
		viewport.dispatchEvent(new Event("scroll"));
		expect(frameRef?.value).toEqual({ height: 420, top: 75 });

		// Closing keyboard resets frame to null.
		viewport.height = 800;
		viewport.offsetTop = 0;
		viewport.dispatchEvent(new Event("resize"));
		expect(frameRef?.value).toBeNull();

		// After unmount, events no longer update the frame.
		wrapper.unmount();
		viewport.height = 350;
		viewport.offsetTop = 10;
		viewport.dispatchEvent(new Event("resize"));
		viewport.dispatchEvent(new Event("scroll"));
		expect(frameRef?.value).toBeNull();
	});

	it("stays null when visualViewport is unavailable", () => {
		Object.defineProperty(window, "visualViewport", { configurable: true, value: null });
		let frameRef: { value: Frame | null } | undefined;
		const Host = defineComponent({
			setup() {
				frameRef = useKeyboardFrame();
				return () => null;
			},
		});
		const wrapper = mount(Host);
		expect(frameRef?.value).toBeNull();
		wrapper.unmount();
	});
});
