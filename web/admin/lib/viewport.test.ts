import { afterEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { matches: boolean }) => void;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

function stubMatchMedia(matches: boolean) {
	const listeners: Listener[] = [];
	const matchMedia = vi.fn((_query: string) => ({ matches, addEventListener: (_type: string, listener: Listener) => listeners.push(listener) }));
	vi.stubGlobal("matchMedia", matchMedia);
	return { matchMedia, listeners };
}

describe("isMobile", () => {
	it("starts from the query and follows its changes", async () => {
		const { matchMedia, listeners } = stubMatchMedia(true);
		const { isMobile } = await import("./viewport");
		expect(matchMedia).toHaveBeenCalledWith("(max-width: 767px)");
		expect(isMobile.value).toBe(true);
		for (const listener of listeners) listener({ matches: false });
		expect(isMobile.value).toBe(false);
	});

	it("is false on a wide screen", async () => {
		stubMatchMedia(false);
		const { isMobile } = await import("./viewport");
		expect(isMobile.value).toBe(false);
	});
});
