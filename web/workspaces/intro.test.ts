// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "ponder-chat:workspace-intro:hidden";

beforeEach(() => {
	vi.resetModules();
	localStorage.clear();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("web/workspaces/intro", () => {
	it("reads initial hidden state from localStorage and persists hideIntro", async () => {
		const mod1 = await import("./intro");
		expect(mod1.introHidden.value).toBe(false);

		mod1.hideIntro();
		expect(mod1.introHidden.value).toBe(true);
		expect(localStorage.getItem(KEY)).toBe("1");

		vi.resetModules();
		const mod2 = await import("./intro");
		expect(mod2.introHidden.value).toBe(true);
	});

	it("handles storage errors gracefully on both read and write", async () => {
		vi.stubGlobal("localStorage", {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
			clear: () => undefined,
		});

		const mod = await import("./intro");
		expect(mod.introHidden.value).toBe(false);
		expect(() => mod.hideIntro()).not.toThrow();
		expect(mod.introHidden.value).toBe(true);
		vi.unstubAllGlobals();
	});
});
