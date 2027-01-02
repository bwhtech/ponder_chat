// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const app = { use: () => app, component: () => app, mount: vi.fn((_selector: string) => undefined) };
	return {
		app,
		createApp: vi.fn((_root: unknown) => app),
		loadLogos: vi.fn(() => Promise.resolve()),
		App: { name: "App" },
	};
});
vi.mock("vue", async (importOriginal) => ({ ...(await importOriginal<typeof import("vue")>()), createApp: mocks.createApp }));
vi.mock("./App.vue", () => ({ default: mocks.App }));
vi.mock("./brand", () => ({ loadLogos: mocks.loadLogos }));
vi.mock("./last-input", () => ({}));
vi.mock("./option-highlight", () => ({}));
vi.mock("./style.css", () => ({}));

describe("main", () => {
	it("measures the scrollbar, loads the logos and mounts the app", async () => {
		const before = document.body.childElementCount;
		await import("./main");
		expect(document.documentElement.style.getPropertyValue("--scroll-gutter")).toMatch(/^\d+px$/);
		expect(document.body.childElementCount).toBe(before);
		expect(mocks.loadLogos).toHaveBeenCalled();
		expect(mocks.createApp).toHaveBeenCalledWith(mocks.App);
		expect(mocks.app.mount).toHaveBeenCalledWith("#app");
	});
});
