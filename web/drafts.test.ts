// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type Ref } from "vue";
import { useDraft } from "./drafts";

const KEY = "ponder-chat:drafts:v1";
type Stored = Record<string, { text: string; savedAt: number }>;

function stored(): Stored {
	const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
	return raw as Stored;
}

function mountDraft(threadId: string, start = "") {
	const text = ref(start);
	const Box = defineComponent({
		setup() {
			useDraft(threadId, text);
			return () => null;
		},
	});
	const app = createApp({ render: () => h(Box) });
	app.mount(document.createElement("div"));
	return { text, unmount: () => app.unmount() };
}

async function typed(text: Ref<string>, value: string) {
	text.value = value;
	await nextTick();
}

beforeEach(() => {
	localStorage.clear();
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 10, 20, 12));
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("useDraft", () => {
	it("fills the box with the thread's draft", () => {
		localStorage.setItem(KEY, JSON.stringify({ t1: { text: "half a thought", savedAt: 1 } }));
		expect(mountDraft("t1").text.value).toBe("half a thought");
		expect(mountDraft("t2", "kept").text.value).toBe("kept");
	});

	it("saves 300 ms after the last keystroke", async () => {
		const { text } = mountDraft("t1");
		await typed(text, "Hel");
		vi.advanceTimersByTime(200);
		await typed(text, "Hello");
		vi.advanceTimersByTime(299);
		expect(stored()).toEqual({});
		vi.advanceTimersByTime(1);
		expect(stored()).toEqual({ t1: { text: "Hello", savedAt: Date.now() } });
	});

	it("drops the draft when the box is cleared", async () => {
		localStorage.setItem(KEY, JSON.stringify({ t1: { text: "x", savedAt: 1 } }));
		const { text } = mountDraft("t1");
		await typed(text, "  ");
		vi.advanceTimersByTime(300);
		expect(stored()).toEqual({});
	});

	it("saves at once when the box goes or the page unloads", async () => {
		const first = mountDraft("t1");
		await typed(first.text, "on unmount");
		first.unmount();
		expect(stored().t1?.text).toBe("on unmount");

		const second = mountDraft("t2");
		await typed(second.text, "on pagehide");
		window.dispatchEvent(new Event("pagehide"));
		expect(stored().t2?.text).toBe("on pagehide");
		second.unmount();
	});

	it("keeps the 50 newest drafts", () => {
		const many: Stored = {};
		for (let i = 0; i < 60; i++) many[`old-${i}`] = { text: "x", savedAt: i };
		localStorage.setItem(KEY, JSON.stringify(many));
		mountDraft("new", "fresh").unmount();
		const kept = stored();
		expect(Object.keys(kept)).toHaveLength(50);
		expect(kept.new?.text).toBe("fresh");
		expect(kept["old-59"]).toBeDefined();
		expect(kept["old-10"]).toBeUndefined();
	});

	it("drops entries of another shape and survives bad data", () => {
		localStorage.setItem(KEY, JSON.stringify({ good: { text: "a", savedAt: 1 }, bad: { text: 1 }, worse: "x" }));
		mountDraft("t", "b").unmount();
		expect(Object.keys(stored()).sort()).toEqual(["good", "t"]);

		localStorage.setItem(KEY, "[1,2]");
		expect(mountDraft("x", "start").text.value).toBe("start");
		localStorage.setItem(KEY, "{broken");
		expect(mountDraft("x", "start").text.value).toBe("start");
	});

	it("keeps the draft in the page when storage is full", async () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceeded");
		});
		const { text, unmount } = mountDraft("t1");
		await typed(text, "kept here");
		expect(() => unmount()).not.toThrow();
	});
});
