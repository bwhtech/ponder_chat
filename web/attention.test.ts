// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";

const favicon = vi.hoisted(() => ({ url: "/favicon.png" }));
vi.mock("./brand", async () => {
	const { ref } = await import("vue");
	return { faviconUrl: () => favicon.url, appName: ref("Ponder Chat") };
});

type Attention = typeof import("./attention");
let attention: Attention;
let hidden = true;

/** A stand-in for the canvas's 2D context: records what was drawn. */
function fakeContext() {
	return {
		drawn: [] as string[],
		fillStyle: "",
		font: "",
		textAlign: "",
		textBaseline: "",
		drawImage() {},
		beginPath() {},
		arc() {},
		fill() {},
		fillText(text: string) {
			this.drawn.push(text);
		},
	};
}
let context: ReturnType<typeof fakeContext> | null;

class LoadingImage {
	onload: (() => void) | null = null;
	onerror: ((error: unknown) => void) | null = null;
	set src(_value: string) {
		queueMicrotask(() => this.onload?.());
	}
}

beforeEach(async () => {
	vi.resetModules();
	vi.useFakeTimers();
	hidden = true;
	vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
	context = fakeContext();
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as unknown as CanvasRenderingContext2D);
	vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:badge");
	vi.stubGlobal("Image", LoadingImage);
	document.head.replaceChildren();
	document.title = "Ponder Chat";
	attention = await import("./attention");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const icon = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.getAttribute("href");

function watchChat() {
	const busy = ref(false);
	const waiting = ref(false);
	const scope = effectScope();
	scope.run(() => attention.useAttention(busy, waiting));
	return { busy, waiting, scope };
}

async function settle() {
	await nextTick();
	await vi.advanceTimersByTimeAsync(0);
}

describe("useAttention", () => {
	it("counts a reply that waits on the person at once, with a badge", async () => {
		const { waiting } = watchChat();
		waiting.value = true;
		await settle();
		expect(document.title).toBe("(1) Ponder Chat");
		expect(icon()).toBe("data:badge");
		expect(context?.drawn).toEqual(["1"]);
	});

	it("counts a finished reply after 2 seconds, unless a new one starts", async () => {
		const { busy } = watchChat();
		busy.value = true;
		await settle();
		busy.value = false;
		await settle();
		await vi.advanceTimersByTimeAsync(1_000);
		busy.value = true;
		await settle();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(document.title).toBe("Ponder Chat");
		busy.value = false;
		await settle();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(document.title).toBe("(1) Ponder Chat");
	});

	it("does not count a finished reply that waits on the person", async () => {
		const { busy, waiting } = watchChat();
		busy.value = true;
		await settle();
		waiting.value = true;
		busy.value = false;
		await settle();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(document.title).toBe("(1) Ponder Chat");
	});

	it("does not count while the tab is seen", async () => {
		hidden = false;
		const { waiting } = watchChat();
		waiting.value = true;
		await settle();
		expect(document.title).toBe("Ponder Chat");
		expect(icon()).toBeUndefined();
	});

	it("writes 9+ past nine", async () => {
		const { waiting } = watchChat();
		for (let i = 0; i < 10; i++) {
			waiting.value = true;
			await settle();
			waiting.value = false;
			await settle();
		}
		expect(document.title).toBe("(9+) Ponder Chat");
		expect(context?.drawn.at(-1)).toBe("9+");
	});

	it("clears when the tab is seen again, back to the plain favicon", async () => {
		const link = Object.assign(document.createElement("link"), { rel: "icon", href: "/favicon.png" });
		document.head.append(link);
		const { waiting } = watchChat();
		waiting.value = true;
		await settle();
		expect(link.getAttribute("href")).toBe("data:badge");
		hidden = false;
		document.dispatchEvent(new Event("visibilitychange"));
		await settle();
		expect(document.title).toBe("Ponder Chat");
		expect(link.getAttribute("href")).toBe("/favicon.png");
		document.dispatchEvent(new Event("visibilitychange"));
		await settle();
		expect(document.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
	});

	it("uses the plain favicon when the canvas has no 2D context", async () => {
		context = null;
		const { waiting } = watchChat();
		waiting.value = true;
		await settle();
		expect(document.title).toBe("(1) Ponder Chat");
		expect(icon()).toBe("/favicon.png");
	});

	it("drops a badge drawn after the tab was seen again", async () => {
		const { waiting } = watchChat();
		waiting.value = true;
		await nextTick();
		hidden = false;
		document.dispatchEvent(new Event("visibilitychange"));
		await settle();
		expect(icon()).toBe("/favicon.png");
		expect(document.title).toBe("Ponder Chat");
	});

	it("stops the finish timer with its scope", async () => {
		const { busy, scope } = watchChat();
		busy.value = true;
		await settle();
		busy.value = false;
		await settle();
		scope.stop();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(document.title).toBe("Ponder Chat");
	});
});
