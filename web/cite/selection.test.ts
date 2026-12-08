// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, ref } from "vue";
import { CITATION_MAX_TEXT } from "./citations";
import { useCiteSelection } from "./selection";
import { SOURCE_ATTRIBUTE } from "./text";

function makeRect(top: number, bottom: number, left: number, right: number): DOMRect {
	return {
		top,
		bottom,
		left,
		right,
		x: left,
		y: top,
		width: right - left,
		height: bottom - top,
		toJSON: () => ({}),
	};
}

function makeRectList(rects: DOMRect[]): DOMRectList {
	return {
		length: rects.length,
		item: (index: number) => rects[index] ?? null,
		[Symbol.iterator]: function* () {
			yield* rects;
		},
	} as unknown as DOMRectList;
}

function mountComposable() {
	let api!: ReturnType<typeof useCiteSelection>;
	const areaRef = ref<HTMLElement | null>(null);
	const Comp = defineComponent({
		setup() {
			api = useCiteSelection(areaRef);
			return { areaRef };
		},
		template: '<div ref="areaRef"></div>',
	});
	const wrapper = mount(Comp, { attachTo: document.body });
	return { wrapper, areaRef, api };
}

let rafCallbacks: FrameRequestCallback[] = [];
let nextRafId = 1;

function flushRaf() {
	const callbacks = rafCallbacks;
	rafCallbacks = [];
	for (const cb of callbacks) cb(0);
}

beforeEach(() => {
	rafCallbacks = [];
	nextRafId = 1;
	vi.useFakeTimers();
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
		rafCallbacks.push(cb);
		return nextRafId++;
	});
	vi.stubGlobal("cancelAnimationFrame", vi.fn());
	Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
	Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	document.getSelection()?.removeAllRanges();
	document.body.innerHTML = "";
});

describe("web/cite/selection", () => {
	it("captures a selection, positions the cite button, updates on scroll/resize, and dismisses", () => {
		const { wrapper, areaRef, api } = mountComposable();
		const area = areaRef.value!;
		area.innerHTML = `<div ${SOURCE_ATTRIBUTE}="m1"><p>Hello world from reply</p></div>`;
		area.getBoundingClientRect = () => makeRect(0, 500, 0, 800);

		let lineRect = makeRect(100, 120, 50, 200);
		const origClone = Range.prototype.cloneRange;
		vi.spyOn(Range.prototype, "cloneRange").mockImplementation(function (this: Range) {
			const cloned = origClone.call(this);
			cloned.getClientRects = () => makeRectList([lineRect]);
			cloned.getBoundingClientRect = () => lineRect;
			return cloned;
		});

		const textNode = area.querySelector("p")!.firstChild!;
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, 11);
		const sel = document.getSelection()!;
		sel.removeAllRanges();
		sel.addRange(range);

		document.dispatchEvent(new Event("selectionchange"));
		// Second selectionchange before rAF flushes should coalesce
		document.dispatchEvent(new Event("selectionchange"));
		expect(rafCallbacks).toHaveLength(1);
		flushRaf();

		expect(api.pending.value).not.toBeNull();
		expect(api.pending.value?.citation.messageId).toBe("m1");
		expect(api.pending.value?.citation.text).toBe("Hello world");
		expect(api.pending.value?.tooLong).toBe(false);
		expect(api.pending.value?.x).toBe(176);
		expect(api.pending.value?.y).toBe(126);

		// Scroll updates coordinates
		lineRect = makeRect(200, 220, 50, 780);
		document.dispatchEvent(new Event("scroll"));
		expect(api.pending.value?.x).toBe(704); // clamped to innerWidth - 96
		expect(api.pending.value?.y).toBe(226);

		// Scroll out of bounds hides pending
		lineRect = makeRect(-50, -10, 50, 200);
		window.dispatchEvent(new Event("resize"));
		expect(api.pending.value).toBeNull();

		// Selection out of bounds initially yields null
		document.dispatchEvent(new Event("selectionchange"));
		flushRaf();
		expect(api.pending.value).toBeNull();

		// Back in bounds, fallback to getBoundingClientRect when getClientRects is empty
		lineRect = makeRect(10, 30, 0, 10);
		vi.spyOn(Range.prototype, "cloneRange").mockImplementation(function (this: Range) {
			const cloned = origClone.call(this);
			cloned.getClientRects = () => makeRectList([]);
			cloned.getBoundingClientRect = () => lineRect;
			return cloned;
		});
		document.dispatchEvent(new Event("selectionchange"));
		flushRaf();
		expect(api.pending.value?.x).toBe(8); // clamped to min 8

		// Non-Escape key does not dismiss
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		expect(api.pending.value).not.toBeNull();

		// Escape dismisses
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(api.pending.value).toBeNull();

		// Re-show then dismiss via method
		document.dispatchEvent(new Event("selectionchange"));
		flushRaf();
		expect(api.pending.value).not.toBeNull();
		api.dismiss();
		expect(api.pending.value).toBeNull();

		wrapper.unmount();
	});

	it("handles pointerdown/pointerup lifecycle, cite-button clicks, and tooLong quotes", () => {
		const { wrapper, areaRef, api } = mountComposable();
		const area = areaRef.value!;
		const longText = "x".repeat(CITATION_MAX_TEXT + 5);
		area.innerHTML = `<div ${SOURCE_ATTRIBUTE}="m-long"><p>${longText}</p></div><button data-cite-button="true">Cite</button>`;
		area.getBoundingClientRect = () => makeRect(0, 500, 0, 800);

		const lineRect = makeRect(50, 70, 50, 200);
		const origClone = Range.prototype.cloneRange;
		vi.spyOn(Range.prototype, "cloneRange").mockImplementation(function (this: Range) {
			const cloned = origClone.call(this);
			cloned.getClientRects = () => makeRectList([lineRect]);
			cloned.getBoundingClientRect = () => lineRect;
			return cloned;
		});

		// pointerup before pointerdown is ignored
		document.dispatchEvent(new Event("pointerup"));
		vi.runAllTimers();
		expect(rafCallbacks).toHaveLength(0);
		expect(api.pending.value).toBeNull();

		// pointerdown outside cite button suppresses update while held
		const pEl = area.querySelector("p")!;
		pEl.dispatchEvent(new Event("pointerdown", { bubbles: true }));

		const textNode = area.querySelector("p")!.firstChild!;
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, longText.length);
		const sel = document.getSelection()!;
		sel.removeAllRanges();
		sel.addRange(range);
		flushRaf();
		expect(api.pending.value).toBeNull();

		// pointerup schedules update after timeout
		document.dispatchEvent(new Event("pointerup"));
		vi.runAllTimers();
		flushRaf();
		expect(api.pending.value?.tooLong).toBe(true);

		// pointerdown on [data-cite-button] preserves pending
		const citeBtn = area.querySelector("[data-cite-button]")!;
		citeBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		expect(api.pending.value).not.toBeNull();

		// Clearing selection clears pending
		sel.removeAllRanges();
		document.dispatchEvent(new Event("selectionchange"));
		flushRaf();
		expect(api.pending.value).toBeNull();

		// Unmounting with a scheduled frame cancels it
		document.dispatchEvent(new Event("selectionchange"));
		wrapper.unmount();
		expect(cancelAnimationFrame).toHaveBeenCalled();
	});
});
