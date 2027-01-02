// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Me } from "./account";

type AuthError = { message?: string; code?: string; status?: number } | null;
type Answer = { status: number; ok: boolean; json: () => Promise<unknown> };

const mocks = vi.hoisted(() => {
	const result = (error: AuthError = null) => Promise.resolve({ error });
	const authClient = {
		signIn: {
			magicLink: vi.fn((_input: unknown) => result()),
			emailOtp: vi.fn((_input: unknown) => result()),
			social: vi.fn((_input: unknown) => result()),
		},
		signOut: vi.fn(() => Promise.resolve()),
	};
	return {
		authClient,
		createAuthClient: vi.fn((_options: unknown) => authClient),
		fromBoot: vi.fn<(key: string) => unknown>(() => undefined),
		me: vi.fn<() => Promise<Answer>>(),
		credits: vi.fn<() => Promise<Answer>>(),
	};
});

vi.mock("better-auth/vue", () => ({ createAuthClient: mocks.createAuthClient }));
vi.mock("better-auth/client/plugins", () => ({ adminClient: () => "admin", emailOTPClient: () => "otp", magicLinkClient: () => "magic" }));
vi.mock("./boot", () => ({ fromBoot: mocks.fromBoot }));
vi.mock("./api", () => ({ client: { api: { me: { $get: mocks.me }, credits: { $get: mocks.credits } } } }));

const account = await import("./account");

const answer = (status: number, body: unknown = {}): Answer => ({ status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) });
const person = (id: string): Me => ({
	user: { id, email: "ana@example.com", name: "Ana", role: "user", adminScope: null },
	credits: { limit: 10, used: 1, remaining: 9, resetsAt: "2026-11-21T00:00:00.000Z", extra: 0, request: null },
	dashboards: { enabled: false, embedOrigin: null },
	mcp: { enabled: false, toolsets: [], toolCount: 0 },
});
const assign = vi.fn<(url: string) => void>();
const deleteDatabase = vi.fn<(name: string) => void>();

beforeEach(() => {
	localStorage.clear();
	account.me.value = undefined;
	account.meError.value = "";
	vi.stubGlobal("location", { assign, pathname: "/chat", search: "?t=1" });
	vi.stubGlobal("indexedDB", { deleteDatabase });
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	mocks.fromBoot.mockReturnValue(undefined);
});

function fillCaches() {
	for (const key of ["ponder-chat:threads", "ponder-chat:drafts:v1", "ponder-chat:model"]) localStorage.setItem(key, "x");
}

describe("loadMe", () => {
	it("reads the boot data first and keeps the caches for that person", async () => {
		fillCaches();
		mocks.fromBoot.mockReturnValue(person("u1"));
		await expect(account.loadMe()).resolves.toEqual(person("u1"));
		expect(mocks.me).not.toHaveBeenCalled();
		expect(localStorage.getItem("ponder-chat:threads")).toBeNull();
		expect(localStorage.getItem("ponder-chat:user")).toBe("u1");
		expect(deleteDatabase).toHaveBeenCalledWith("ponder-chat");
	});

	it("keeps the caches of the same person", async () => {
		localStorage.setItem("ponder-chat:user", "u1");
		fillCaches();
		mocks.fromBoot.mockReturnValue(person("u1"));
		await account.loadMe();
		expect(localStorage.getItem("ponder-chat:threads")).toBe("x");
		expect(deleteDatabase).not.toHaveBeenCalled();
	});

	it("is null when the boot data says no one is signed in", async () => {
		mocks.fromBoot.mockReturnValue(null);
		await expect(account.loadMe()).resolves.toBeNull();
		expect(localStorage.getItem("ponder-chat:user")).toBeNull();
	});

	it("asks the API without boot data", async () => {
		mocks.me.mockResolvedValue(answer(200, person("u2")));
		await expect(account.loadMe()).resolves.toEqual(person("u2"));
		expect(account.meError.value).toBe("");
	});

	it("is null when the API says signed out", async () => {
		mocks.me.mockResolvedValue(answer(401));
		await expect(account.loadMe()).resolves.toBeNull();
		mocks.me.mockResolvedValue(answer(403));
		await expect(account.loadMe()).resolves.toBeNull();
	});

	it("keeps who it knew and says why when the server fails or is offline", async () => {
		account.me.value = null;
		mocks.me.mockResolvedValue(answer(500));
		await expect(account.loadMe()).resolves.toBeNull();
		expect(account.meError.value).toContain("could not reach the server");
		account.meError.value = "";
		mocks.me.mockRejectedValue(new Error("offline"));
		await account.loadMe();
		expect(account.meError.value).toContain("could not reach the server");
	});
});

describe("refreshCredits", () => {
	it("updates today's credits for the person signed in", async () => {
		account.me.value = person("u1");
		mocks.credits.mockResolvedValue(answer(200, { ...person("u1").credits, used: 5, remaining: 5 }));
		await account.refreshCredits();
		expect(account.me.value?.credits).toMatchObject({ used: 5, remaining: 5 });
	});

	it("leaves things as they are on a refusal or when signed out", async () => {
		account.me.value = person("u1");
		mocks.credits.mockResolvedValue(answer(500));
		await account.refreshCredits();
		expect(account.me.value?.credits).toEqual(person("u1").credits);
		account.me.value = null;
		mocks.credits.mockResolvedValue(answer(200, { used: 9 }));
		await account.refreshCredits();
		expect(account.me.value).toBeNull();
	});
});

describe("sendSignInLink", () => {
	it("sends the email through Better Auth, made once with its plugins", async () => {
		await account.sendSignInLink("a@x.io");
		await account.sendSignInLink("a@x.io");
		expect(mocks.authClient.signIn.magicLink).toHaveBeenCalledWith({ email: "a@x.io", callbackURL: "/", errorCallbackURL: "/?sign-in=failed" });
		expect(mocks.createAuthClient).toHaveBeenCalledTimes(1);
	});

	it("returns magic-link sign-ins to /consent when completing an OAuth request", async () => {
		vi.stubGlobal("location", { assign, pathname: "/", search: "?client_id=c1&sig=s1&exp=999" });
		await account.sendSignInLink("a@x.io");
		expect(mocks.authClient.signIn.magicLink).toHaveBeenCalledWith({
			email: "a@x.io",
			callbackURL: "/consent?client_id=c1&sig=s1&exp=999",
			errorCallbackURL: "/?sign-in=failed",
		});
	});

	it("throws Better Auth's message, or a plain one", async () => {
		mocks.authClient.signIn.magicLink.mockResolvedValueOnce({ error: { message: "Rate limited" } });
		await expect(account.sendSignInLink("a@x.io")).rejects.toThrow("Rate limited");
		mocks.authClient.signIn.magicLink.mockResolvedValueOnce({ error: {} });
		await expect(account.sendSignInLink("a@x.io")).rejects.toThrow("The email could not be sent.");
	});
});

describe("signInWithCode", () => {
	it("signs in and loads who is signed in", async () => {
		mocks.me.mockResolvedValue(answer(200, person("u3")));
		await account.signInWithCode("a@x.io", "123456");
		expect(mocks.authClient.signIn.emailOtp).toHaveBeenCalledWith({ email: "a@x.io", otp: "123456" });
		expect(account.me.value).toEqual(person("u3"));
	});

	it("follows OAuth continuation redirects returned by Better Auth after OTP sign-in", async () => {
		mocks.authClient.signIn.emailOtp.mockResolvedValueOnce({ data: { redirect: true, url: "/consent?client_id=c1&sig=s1" }, error: null } as unknown as { error: AuthError });
		await account.signInWithCode("a@x.io", "123456");
		expect(assign).toHaveBeenCalledWith("/consent?client_id=c1&sig=s1");
	});

	it("signs out again a code that worked but is no longer wanted", async () => {
		mocks.authClient.signOut.mockRejectedValueOnce(new Error("ignored"));
		await expect(account.signInWithCode("a@x.io", "1", () => false)).resolves.toBeUndefined();
		expect(mocks.authClient.signOut).toHaveBeenCalled();
	});

	it("reports nothing for a code no longer wanted that failed", async () => {
		mocks.authClient.signIn.emailOtp.mockResolvedValueOnce({ error: { code: "INVALID_OTP" } });
		await expect(account.signInWithCode("a@x.io", "1", () => false)).resolves.toBeUndefined();
		expect(mocks.authClient.signOut).not.toHaveBeenCalled();
	});

	it("words Better Auth's errors", async () => {
		const cases: [NonNullable<AuthError>, string][] = [
			[{ code: "INVALID_OTP" }, "That code is not right. Check the email and try again."],
			[{ code: "OTP_EXPIRED" }, "That code has expired. Ask for a new email."],
			[{ code: "TOO_MANY_ATTEMPTS" }, "Too many wrong codes. Ask for a new email."],
			[{ status: 429 }, "Too many tries. Wait a minute, then try again."],
			[{ message: "Odd" }, "Odd"],
			[{}, "Could not sign in."],
		];
		for (const [error, message] of cases) {
			mocks.authClient.signIn.emailOtp.mockResolvedValueOnce({ error });
			await expect(account.signInWithCode("a@x.io", "1")).rejects.toThrow(message);
		}
	});

	it("says so when who is signed in cannot be read", async () => {
		mocks.me.mockRejectedValueOnce(new Error("offline"));
		await expect(account.signInWithCode("a@x.io", "1")).rejects.toThrow("Then reload the page.");
		mocks.me.mockResolvedValueOnce(answer(401));
		await expect(account.signInWithCode("a@x.io", "1")).rejects.toThrow("Could not sign in. Reload the page and try again.");
	});
});

describe("signInWithMicrosoft", () => {
	it("goes to Microsoft, coming back to this page", async () => {
		await account.signInWithMicrosoft();
		expect(mocks.authClient.signIn.social).toHaveBeenCalledWith({ provider: "microsoft", callbackURL: "/chat?t=1", errorCallbackURL: "/?sign-in=failed&with=microsoft" });
	});

	it("comes back to the new thread the page was on", async () => {
		history.replaceState({ newThread: "n1" }, "");
		onTestFinished(() => history.replaceState(null, ""));
		await account.signInWithMicrosoft();
		expect(mocks.authClient.signIn.social).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/chat?t=n1" }));
	});

	it("throws when it cannot send the person", async () => {
		mocks.authClient.signIn.social.mockResolvedValueOnce({ error: { status: 429 } });
		await expect(account.signInWithMicrosoft()).rejects.toThrow("Too many tries.");
		mocks.authClient.signIn.social.mockResolvedValueOnce({ error: { status: 500 } });
		await expect(account.signInWithMicrosoft()).rejects.toThrow("Microsoft sign-in is not available now.");
	});
});

describe("signOut", () => {
	it("signs out, clears this device's caches and goes home", async () => {
		fillCaches();
		localStorage.setItem("ponder-chat:user", "u1");
		await account.signOut();
		expect(mocks.authClient.signOut).toHaveBeenCalled();
		expect(localStorage.length).toBe(0);
		expect(assign).toHaveBeenCalledWith("/");
	});
});
