import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fromBoot = vi.hoisted(() => vi.fn<(key: string) => { microsoft: boolean; email: boolean } | undefined>(() => undefined));
vi.mock("./boot", () => ({ fromBoot }));

let module: typeof import("./sign-in-providers");

beforeEach(async () => {
	vi.resetModules();
	module = await import("./sign-in-providers");
});
afterEach(() => {
	vi.unstubAllGlobals();
	fromBoot.mockReset();
});

const answer = (body: unknown, status = 200) => vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));

describe("loadSignInProviders", () => {
	it("starts with email only", () => {
		expect(module.signInWith).toEqual({ microsoft: false, email: true });
	});

	it("takes the boot data, once", async () => {
		fromBoot.mockReturnValue({ microsoft: true, email: false });
		const first = module.loadSignInProviders();
		expect(module.loadSignInProviders()).toBe(first);
		await first;
		expect(fromBoot).toHaveBeenCalledWith("signIn");
		expect(module.signInWith).toEqual({ microsoft: true, email: false });
	});

	it("asks the API without boot data", async () => {
		vi.stubGlobal("fetch", answer({ microsoft: true, email: false }));
		await module.loadSignInProviders();
		expect(module.signInWith).toEqual({ microsoft: true, email: false });
	});

	it("never turns email off without Microsoft on", async () => {
		vi.stubGlobal("fetch", answer({ microsoft: false, email: false }));
		await module.loadSignInProviders();
		expect(module.signInWith).toEqual({ microsoft: false, email: true });
	});

	it("keeps email on for a refusal, a bad answer or offline", async () => {
		vi.stubGlobal("fetch", answer({}, 500));
		await module.loadSignInProviders();
		expect(module.signInWith).toEqual({ microsoft: false, email: true });

		vi.resetModules();
		module = await import("./sign-in-providers");
		vi.stubGlobal("fetch", answer([1]));
		await module.loadSignInProviders();
		expect(module.signInWith).toEqual({ microsoft: false, email: true });

		vi.resetModules();
		module = await import("./sign-in-providers");
		vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.reject(new Error("offline"))));
		await module.loadSignInProviders();
		expect(module.signInWith).toEqual({ microsoft: false, email: true });
	});
});
