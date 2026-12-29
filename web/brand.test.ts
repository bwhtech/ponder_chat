// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogoVersions } from "./brand";

const fromBoot = vi.hoisted(() => vi.fn<(key: string) => LogoVersions | string | undefined>(() => undefined));
vi.mock("./boot", () => ({ fromBoot }));

type Brand = typeof import("./brand");
let brand: Brand;

beforeEach(async () => {
	vi.resetModules();
	brand = await import("./brand");
	const link = Object.assign(document.createElement("link"), { rel: "icon", href: "/favicon.png" });
	document.head.replaceChildren(link);
});
afterEach(() => {
	vi.unstubAllGlobals();
	fromBoot.mockReset();
});

const iconHref = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.getAttribute("href");

describe("logoUrl and faviconUrl", () => {
	it("are Ponder's own without an organisation logo", () => {
		expect(brand.logoUrl("light")).toBe("/logo-light.svg");
		expect(brand.logoUrl("dark")).toBe("/logo-dark.svg");
		expect(brand.faviconUrl()).toBe("/favicon.png");
	});

	it("use the organisation's logos, with dark falling back to light", () => {
		brand.setLogos({ light: 5, dark: null });
		expect(brand.logoUrl("light")).toBe("/api/brand/logo/light?v=5");
		expect(brand.logoUrl("dark")).toBe("/api/brand/logo/light?v=5");
		expect(brand.faviconUrl()).toBe("/api/brand/logo/light?v=5");
		expect(iconHref()).toBe("/api/brand/logo/light?v=5");
		brand.setLogos({ light: 5, dark: 9 });
		expect(brand.logoUrl("dark")).toBe("/api/brand/logo/dark?v=9");
	});

	it("show Ponder's dark logo when only a dark one is set and light is asked", () => {
		brand.setLogos({ light: null, dark: 3 });
		expect(brand.logoUrl("light")).toBe("/logo-light.svg");
		expect(brand.logoUrl("dark")).toBe("/api/brand/logo/dark?v=3");
	});

	it("set logos without an icon link", () => {
		document.head.replaceChildren();
		brand.setLogos({ light: 1, dark: null });
		expect(brand.logos.light).toBe(1);
	});
});

describe("isLogoVersions", () => {
	it("accepts numbers and nulls for both themes", () => {
		expect(brand.isLogoVersions({ light: null, dark: null })).toBe(true);
		expect(brand.isLogoVersions({ light: 1, dark: 2 })).toBe(true);
		expect(brand.isLogoVersions({ light: "1", dark: null })).toBe(false);
		expect(brand.isLogoVersions({ light: null })).toBe(false);
		expect(brand.isLogoVersions(null)).toBe(false);
	});
});

describe("loadLogos", () => {
	it("takes the boot data first, and loads once", async () => {
		fromBoot.mockImplementation((key) => (key === "logos" ? { light: 7, dark: null } : key === "appName" ? "Acme AI" : undefined));
		const fetchStub = vi.fn<typeof fetch>();
		vi.stubGlobal("fetch", fetchStub);
		const first = brand.loadLogos();
		expect(brand.loadLogos()).toBe(first);
		await first;
		expect(fromBoot).toHaveBeenCalledWith("logos");
		expect(fromBoot).toHaveBeenCalledWith("appName");
		expect(brand.logos).toEqual({ light: 7, dark: null });
		expect(brand.appName.value).toBe("Acme AI");
		expect(brand.brandName.value).toBe("Acme AI");
		expect(brand.adminTitle.value).toBe("Acme AI Admin");
		expect(document.title).toBe("Acme AI");
		expect(localStorage.getItem("ponder-app-name")).toBe("Acme AI");
		brand.setAppName("");
		expect(brand.brandName.value).toBe("Ponder");
		expect(localStorage.getItem("ponder-app-name")).toBeNull();
		expect(fetchStub).not.toHaveBeenCalled();
	});

	it("asks the API without boot data", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ logos: { light: 2, dark: 4 }, appName: "Foundation AI" }))),
		);
		await brand.loadLogos();
		expect(brand.logos).toEqual({ light: 2, dark: 4 });
		expect(brand.appName.value).toBe("Foundation AI");
	});

	it("keeps Ponder's logo on a refusal, a bad answer or offline", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>(() => Promise.resolve(new Response("", { status: 500 }))),
		);
		await brand.loadLogos();
		expect(brand.logos).toEqual({ light: null, dark: null });

		vi.resetModules();
		brand = await import("./brand");
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ logos: { light: "x" } }))),
		);
		await brand.loadLogos();
		expect(brand.logos).toEqual({ light: null, dark: null });

		vi.resetModules();
		brand = await import("./brand");
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>(() => Promise.reject(new Error("offline"))),
		);
		await expect(brand.loadLogos()).resolves.toBeUndefined();
		expect(brand.logos).toEqual({ light: null, dark: null });
	});
});
