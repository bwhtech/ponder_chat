// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	fromBoot: vi.fn<(key: string) => string[] | undefined>(() => undefined),
	loadChatSdk: vi.fn(() => Promise.resolve({})),
	loadTranscript: vi.fn(() => Promise.resolve({})),
}));
vi.mock("./boot", () => ({ fromBoot: mocks.fromBoot }));
vi.mock("./lazy-chat", () => ({ loadChatSdk: mocks.loadChatSdk }));
vi.mock("./transcript-parts", () => ({ loadTranscript: mocks.loadTranscript }));

const { afterLoad, prefetchChat, preloadChat } = await import("./preload");

/** Whether this browser has <link rel="prefetch">: Safari has not. */
function prefetchSupported(supported: boolean) {
	const tokens: unknown = Object.getPrototypeOf(document.createElement("link").relList);
	vi.spyOn(tokens as DOMTokenList, "supports").mockReturnValue(supported);
}

const prefetchLinks = () => Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'));
const flush = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => document.head.replaceChildren());
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	mocks.fromBoot.mockReturnValue(undefined);
});

describe("preloadChat", () => {
	it("loads the SDK and the transcript", async () => {
		await preloadChat();
		expect(mocks.loadChatSdk).toHaveBeenCalled();
		expect(mocks.loadTranscript).toHaveBeenCalled();
	});

	it("never fails", async () => {
		mocks.loadChatSdk.mockRejectedValueOnce(new Error("offline"));
		await expect(preloadChat()).resolves.toBeUndefined();
	});
});

describe("prefetchChat", () => {
	it("loads the chat's later code without a list", () => {
		prefetchChat();
		expect(mocks.loadChatSdk).toHaveBeenCalled();
		mocks.fromBoot.mockReturnValue([]);
		prefetchChat();
		expect(mocks.loadTranscript).toHaveBeenCalledTimes(2);
	});

	it("adds a prefetch link per file, typed by its extension", () => {
		prefetchSupported(true);
		mocks.fromBoot.mockReturnValue(["/a.js", "/b.css", "/c.woff2"]);
		prefetchChat();
		const links = prefetchLinks();
		expect(links.map((link) => link.getAttribute("href"))).toEqual(["/a.js", "/b.css", "/c.woff2"]);
		expect(links.map((link) => link.getAttribute("as"))).toEqual(["script", "style", null]);
		expect(links.every((link) => link.crossOrigin === "anonymous")).toBe(true);
		expect(mocks.loadChatSdk).not.toHaveBeenCalled();
	});

	it("fetches the files one at a time where prefetch is missing, past failures", async () => {
		prefetchSupported(false);
		const fetchStub = vi.fn<typeof fetch>((input) => (String(input) === "/a.js" ? Promise.reject(new Error("offline")) : Promise.resolve(new Response("x"))));
		vi.stubGlobal("fetch", fetchStub);
		mocks.fromBoot.mockReturnValue(["/a.js", "/b.js"]);
		prefetchChat();
		await flush();
		expect(fetchStub.mock.calls.map(([input]) => String(input))).toEqual(["/a.js", "/b.js"]);
		expect(fetchStub.mock.calls[1]?.[1]).toMatchObject({ mode: "cors", credentials: "same-origin", priority: "low" });
		expect(prefetchLinks()).toHaveLength(0);
	});

	it("skips idle prefetch when Data Saver is enabled", () => {
		prefetchSupported(true);
		vi.stubGlobal("navigator", { connection: { saveData: true } });
		mocks.fromBoot.mockReturnValue(["/a.js"]);
		prefetchChat();
		expect(prefetchLinks()).toHaveLength(0);
		expect(mocks.loadChatSdk).not.toHaveBeenCalled();
	});
});

describe("afterLoad", () => {
	it("runs when idle once the page is complete", () => {
		const idle = vi.fn((task: () => void, _options?: { timeout: number }) => {
			task();
			return 1;
		});
		vi.stubGlobal("requestIdleCallback", idle);
		vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
		const task = vi.fn(() => undefined);
		afterLoad(task);
		expect(idle).toHaveBeenCalledWith(task, { timeout: 5000 });
		expect(task).toHaveBeenCalled();
	});

	it("waits for load, and falls back to a timer without requestIdleCallback", () => {
		vi.useFakeTimers();
		try {
			Reflect.deleteProperty(window, "requestIdleCallback");
			vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
			const task = vi.fn(() => undefined);
			afterLoad(task);
			expect(task).not.toHaveBeenCalled();
			window.dispatchEvent(new Event("load"));
			vi.advanceTimersByTime(499);
			expect(task).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(task).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
