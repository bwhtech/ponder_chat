// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type OnError = (error: unknown, to: unknown, from: { matched: unknown[] }) => void;

const mocks = vi.hoisted(() => {
	const router = {
		isReady: vi.fn(() => Promise.resolve()),
		onError: vi.fn((_handler: OnError) => undefined),
		resolve: vi.fn((_to: unknown) => ({ href: "/admin/people" })),
	};
	const app = { use: vi.fn((_plugin: unknown) => app), mount: vi.fn((_selector: string) => undefined) };
	return {
		router,
		app,
		createApp: vi.fn((_root: unknown) => app),
		createRouter: vi.fn((_options: unknown) => router),
		createWebHistory: vi.fn((base: string) => ({ base })),
		loadLogos: vi.fn(() => Promise.resolve()),
		askViewer: vi.fn(() => Promise.resolve()),
		viewer: { value: undefined as unknown },
		scope: { value: "org" as "org" | "team" | null },
		viewerError: { value: false },
		isMobile: { value: false },
		pages: [vi.fn(() => Promise.resolve({})), vi.fn(() => Promise.reject(new Error("offline")))],
		warmablePages: vi.fn<(...args: unknown[]) => (() => Promise<unknown>)[]>(),
	};
});
vi.mock("vue", async (importOriginal) => ({ ...(await importOriginal<typeof import("vue")>()), createApp: mocks.createApp }));
vi.mock("vue-router", () => ({ createRouter: mocks.createRouter, createWebHistory: mocks.createWebHistory }));
vi.mock("./App.vue", () => ({ default: { name: "AdminApp" } }));
vi.mock("../brand", () => ({ loadLogos: mocks.loadLogos }));
vi.mock("../option-highlight", () => ({}));
vi.mock("./style.css", () => ({}));
vi.mock("./lib/viewport", () => ({ isMobile: mocks.isMobile }));
vi.mock("./router", () => ({ pages: mocks.pages, warmablePages: mocks.warmablePages, routes: [{ path: "/" }] }));
vi.mock("./store", () => ({ askViewer: mocks.askViewer, scope: mocks.scope, viewer: mocks.viewer, viewerError: mocks.viewerError }));

class FakeAnimation {
	startTime: number | null = 500;
	constructor(public animationName: string) {}
}

const assign = vi.fn<(url: string) => void>();
const reload = vi.fn(() => undefined);

beforeEach(() => {
	vi.resetModules();
	mocks.viewer.value = { user: { id: "u" } };
	mocks.scope.value = "org";
	mocks.isMobile.value = false;
	mocks.viewerError.value = false;
	mocks.warmablePages.mockReturnValue(mocks.pages);
	mocks.router.isReady.mockResolvedValue(undefined);
	vi.stubGlobal("location", { assign, reload });
	vi.stubGlobal("CSSAnimation", FakeAnimation);
	vi.stubGlobal("requestIdleCallback", (run: () => void) => run());
	document.body.innerHTML = `
		<div id="app"><div inert aria-hidden="true" aria-busy="true"><span class="sr-only">Loading</span><main data-boot-body-host><div class="skeleton"></div></main></div></div>`;
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

async function start() {
	await import("./main");
	await vi.waitFor(() => expect(mocks.askViewer).toHaveBeenCalled());
	await new Promise((resolve) => setTimeout(resolve));
}

describe("admin main", () => {
	it("makes the router under /admin/ and mounts once the viewer, logo and first page are here", async () => {
		const pulse = new FakeAnimation("pulse");
		const other = new FakeAnimation("spin");
		document.getAnimations = () => [pulse, other] as unknown as Animation[];
		await start();
		expect(mocks.createWebHistory).toHaveBeenCalledWith("/admin/");
		expect(mocks.createRouter).toHaveBeenCalledWith({ history: { base: "/admin/" }, routes: [{ path: "/" }] });
		expect(mocks.app.use).toHaveBeenCalledWith(mocks.router);
		expect(mocks.app.mount).toHaveBeenCalledWith("#app");
		expect(pulse.startTime).toBe(0);
		expect(other.startTime).toBe(500);
		for (const page of mocks.pages) expect(page).toHaveBeenCalled();
	});

	it("warms the pages on a timer without requestIdleCallback", async () => {
		vi.stubGlobal("requestIdleCallback", undefined);
		document.getAnimations = () => [];
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		await import("./main");
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.app.mount).toHaveBeenCalled();
		expect(mocks.pages[0]).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(mocks.pages[0]).toHaveBeenCalled();
	});

	it("does not mount for a signed-out person, who is leaving", async () => {
		mocks.viewer.value = undefined;
		await start();
		expect(mocks.app.mount).not.toHaveBeenCalled();
	});

	it("mounts to show the error when the viewer could not be loaded", async () => {
		mocks.viewer.value = undefined;
		mocks.viewerError.value = true;
		document.getAnimations = () => [];
		await start();
		expect(mocks.app.mount).toHaveBeenCalled();
	});

	it("does not wait more than 1.5 seconds for the logo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		document.getAnimations = () => [];
		mocks.loadLogos.mockReturnValueOnce(new Promise(() => undefined));
		await import("./main");
		await vi.advanceTimersByTimeAsync(1_499);
		expect(mocks.app.mount).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(mocks.app.mount).toHaveBeenCalled();
	});

	it("keeps the frame and says the page could not load when its code fails", async () => {
		mocks.router.isReady.mockRejectedValueOnce(new Error("chunk failed"));
		await start();
		expect(mocks.app.mount).not.toHaveBeenCalled();
		const frame = document.querySelector("#app > div");
		expect(frame?.hasAttribute("inert")).toBe(false);
		expect(frame?.hasAttribute("aria-hidden")).toBe(false);
		expect(frame?.hasAttribute("aria-busy")).toBe(false);
		expect(document.querySelector(".sr-only")).toBeNull();
		const alert = document.querySelector("[data-boot-body-host] [role=alert]");
		expect(alert?.textContent).toContain("This page could not load");
		expect(alert?.textContent).toContain("Check your connection, then try again.");
		expect(document.querySelector(".skeleton")).toBeNull();
		alert?.querySelector("button")?.click();
		expect(reload).toHaveBeenCalled();
	});

	it("loads a fresh page when a later page's code fails to load", async () => {
		await start();
		const handler = mocks.router.onError.mock.calls[0]?.[0];
		if (!handler) throw new Error("No error handler");
		handler(new TypeError("Failed to fetch dynamically imported module: /a.js"), { path: "/people" }, { matched: [{}] });
		expect(mocks.router.resolve).toHaveBeenCalledWith({ path: "/people" });
		expect(assign).toHaveBeenCalledWith("/admin/people");

		assign.mockClear();
		handler(new TypeError("Failed to fetch dynamically imported module"), { path: "/" }, { matched: [] });
		handler(new Error("Something else"), { path: "/" }, { matched: [{}] });
		expect(assign).not.toHaveBeenCalled();
	});
});
