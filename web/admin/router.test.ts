import type { RouteLocationNormalized, NavigationGuardWithThis } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const isMobile = vi.hoisted(() => ({ value: false }));
vi.mock("./lib/viewport", () => ({ isMobile }));
for (const page of ["Overview", "Requests", "People", "Person", "Skills", "SkillEdit", "Teams", "Team", "Tools", "Workspaces", "Activity", "Settings"]) {
	vi.doMock(`./pages/${page}.vue`, () => ({ default: { name: page } }));
}

const { pages, routes, warmablePages } = await import("./router");
const { settingsOpen } = await import("./store");

afterEach(() => {
	settingsOpen.value = false;
	isMobile.value = false;
});

function guard() {
	const route = routes.find((each) => each.path === "/settings");
	return route?.beforeEnter as NavigationGuardWithThis<undefined>;
}

const from = (matched: number) => ({ matched: Array.from({ length: matched }, () => ({})) }) as unknown as RouteLocationNormalized;
const to = {} as RouteLocationNormalized;
const call = (matched: number): unknown => guard().call(undefined, to, from(matched), () => undefined);

describe("routes", () => {
	it("has each page, and sends unknown paths home", () => {
		expect(routes.map((route) => route.path)).toEqual([
			"/",
			"/requests",
			"/people",
			"/people/:id",
			"/skills",
			"/skills/:id(\\d+)",
			"/teams",
			"/teams/:id",
			"/tools",
			"/workspaces",
			"/activity",
			"/settings",
			"/:path(.*)*",
		]);
		expect(routes.at(-1)).toMatchObject({ redirect: "/" });
	});

	it("loads each page's code", async () => {
		const loaded = await Promise.all(pages.map((page) => page()));
		expect(loaded.map((module) => (module as { default: { name: string } }).default.name)).toEqual([
			"Overview",
			"Requests",
			"People",
			"Person",
			"Skills",
			"SkillEdit",
			"Teams",
			"Team",
			"Tools",
			"Workspaces",
			"Activity",
			"Settings",
		]);
	});

	it("warms only reachable, lightweight pages for each admin scope and viewport", async () => {
		const names = async (loaders: (() => Promise<unknown>)[]) =>
			(await Promise.all(loaders.map((page) => page()))).map((module) => (module as { default: { name: string } }).default.name);

		expect(await names(warmablePages("org", false))).toEqual(["Overview", "Requests", "People", "Person", "Skills", "Teams", "Team", "Tools", "Workspaces", "Activity"]);
		expect(await names(warmablePages("org", true))).toEqual(["Overview", "Requests", "People", "Person", "Skills", "Teams", "Team", "Tools", "Workspaces", "Activity", "Settings"]);
		expect(await names(warmablePages("team", false))).toEqual(["Teams", "Team"]);
		expect(await names(warmablePages(null, false))).toEqual([]);
	});
});

describe("the settings guard", () => {
	it("opens the Settings page on a phone", () => {
		isMobile.value = true;
		expect(call(1)).toBe(true);
		expect(settingsOpen.value).toBe(false);
	});

	it("opens the dialog over the current page on a wider screen", () => {
		expect(call(1)).toBe(false);
		expect(settingsOpen.value).toBe(true);
	});

	it("opens the dialog over the overview when settings is the first page", () => {
		expect(call(0)).toBe("/");
		expect(settingsOpen.value).toBe(true);
	});
});
