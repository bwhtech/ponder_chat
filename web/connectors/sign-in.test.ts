// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInMessage } from "./api";
import { goToSignIn, openSignInWindow, waitForSignIn } from "./sign-in";

class FakeBroadcastChannel {
	static channels = new Map<string, Set<FakeBroadcastChannel>>();
	readonly name: string;
	closed = false;
	private listeners = new Set<(event: MessageEvent) => void>();

	constructor(name: string) {
		this.name = name;
		let set = FakeBroadcastChannel.channels.get(name);
		if (!set) {
			set = new Set();
			FakeBroadcastChannel.channels.set(name, set);
		}
		set.add(this);
	}

	addEventListener(type: string, listener: (event: MessageEvent) => void) {
		if (type === "message") this.listeners.add(listener);
	}

	removeEventListener(type: string, listener: (event: MessageEvent) => void) {
		if (type === "message") this.listeners.delete(listener);
	}

	postMessage(data: unknown) {
		const peers = FakeBroadcastChannel.channels.get(this.name) ?? new Set();
		for (const peer of peers) {
			if (peer === this || peer.closed) continue;
			const event = new MessageEvent("message", { data, origin: location.origin });
			for (const listener of peer.listeners) listener(event);
		}
	}

	close() {
		this.closed = true;
		FakeBroadcastChannel.channels.get(this.name)?.delete(this);
	}
}

function makePopup(closed = false) {
	return {
		closed,
		location: { href: "about:blank" },
		close: vi.fn(),
	} as unknown as Window & { closed: boolean; location: { href: string }; close: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
	FakeBroadcastChannel.channels.clear();
	vi.useFakeTimers();
	vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("web/connectors/sign-in", () => {
	it("openSignInWindow returns null on coarse pointer or standalone display, and opens centered popup on desktop", () => {
		const openSpy = vi.fn().mockReturnValue(makePopup());
		vi.stubGlobal("open", openSpy);

		vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
		expect(openSignInWindow()).toBeNull();
		expect(openSpy).not.toHaveBeenCalled();

		vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)" }));
		expect(openSignInWindow()).toBeNull();

		vi.stubGlobal("matchMedia", () => ({ matches: false }));
		vi.stubGlobal("screenX", 100);
		vi.stubGlobal("screenY", 50);
		vi.stubGlobal("outerWidth", 1200);
		vi.stubGlobal("outerHeight", 900);

		const win = openSignInWindow();
		expect(win).not.toBeNull();
		expect(openSpy).toHaveBeenCalledWith(
			"about:blank",
			"ponder-connector-sign-in",
			expect.stringContaining("popup,width=520,height=720"),
		);
	});

	it("goToSignIn navigates open popup or falls back to location.assign", () => {
		const popup = makePopup(false);
		goToSignIn(popup, "https://auth.example/start");
		expect(popup.location.href).toBe("https://auth.example/start");

		const assignSpy = vi.fn();
		vi.stubGlobal("location", { ...window.location, origin: window.location.origin, href: window.location.href, assign: assignSpy });

		goToSignIn(null, "https://auth.example/same-tab");
		expect(assignSpy).toHaveBeenCalledWith("https://auth.example/same-tab");

		const closedPopup = makePopup(true);
		goToSignIn(closedPopup, "https://auth.example/closed");
		expect(assignSpy).toHaveBeenCalledWith("https://auth.example/closed");
	});

	it("waitForSignIn resolves on matching BroadcastChannel message and filters mismatches", async () => {
		const popup = makePopup(false);
		const waiting = waitForSignIn(popup, { authorizeUrl: "https://auth.example/go?state=s-1", id: "c1" });
		const sender = new FakeBroadcastChannel("ponder-connectors");

		// Invalid payloads and wrong state are ignored
		sender.postMessage({ type: "other", ok: true });
		sender.postMessage({ type: "ponder:connector-sign-in", ok: "yes" });
		sender.postMessage({ type: "ponder:connector-sign-in", ok: true, state: "s-other" });

		// Cross-origin window message is ignored
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://evil.example",
				data: { type: "ponder:connector-sign-in", ok: true, state: "s-1" },
			}),
		);

		const good: SignInMessage = { type: "ponder:connector-sign-in", ok: true, state: "s-1", id: "c1" };
		sender.postMessage(good);

		await expect(waiting).resolves.toEqual({ kind: "answered", message: good });
		sender.close();
	});

	it("waitForSignIn falls back to connector id or accepts when neither state nor id is present", async () => {
		const popup1 = makePopup(false);
		const wait1 = waitForSignIn(popup1, { authorizeUrl: "https://auth.example/go", id: "c-2" });
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: location.origin,
				data: { type: "ponder:connector-sign-in", ok: true, id: "c-other" },
			}),
		);
		const matchedById: SignInMessage = { type: "ponder:connector-sign-in", ok: true, id: "c-2" };
		window.dispatchEvent(new MessageEvent("message", { origin: location.origin, data: matchedById }));
		await expect(wait1).resolves.toEqual({ kind: "answered", message: matchedById });

		const popup2 = makePopup(false);
		const wait2 = waitForSignIn(popup2, { authorizeUrl: "https://auth.example/go" });
		const bare: SignInMessage = { type: "ponder:connector-sign-in", ok: false, error: "Denied" };
		window.dispatchEvent(new MessageEvent("message", { origin: location.origin, data: bare }));
		await expect(wait2).resolves.toEqual({ kind: "answered", message: bare });
	});

	it("waitForSignIn polls closed state twice and delivers late messages to onLate", async () => {
		const popup = makePopup(false);
		const onLate = vi.fn();
		const waiting = waitForSignIn(popup, { authorizeUrl: "https://auth.example/go?state=late-1", onLate });

		// Still open -> resets closedOnce
		vi.advanceTimersByTime(500);
		popup.closed = true;
		// First closed poll -> sets closedOnce, doesn't settle yet
		vi.advanceTimersByTime(500);
		// Reopens -> resets closedOnce
		popup.closed = false;
		vi.advanceTimersByTime(500);
		// Closes for real -> two consecutive closed polls settle as "closed"
		popup.closed = true;
		vi.advanceTimersByTime(1000);

		await expect(waiting).resolves.toEqual({ kind: "closed" });

		// Channel stays open for late message when onLate is provided
		const sender = new FakeBroadcastChannel("ponder-connectors");
		const lateMsg: SignInMessage = { type: "ponder:connector-sign-in", ok: true, state: "late-1" };
		sender.postMessage(lateMsg);
		expect(onLate).toHaveBeenCalledWith(lateMsg);
		sender.close();
	});

	it("waitForSignIn stops immediately on close without onLate, handles expiry, and handles abort signals", async () => {
		// Close without onLate
		const p1 = makePopup(true);
		const w1 = waitForSignIn(p1, { authorizeUrl: "https://auth.example/go" });
		vi.advanceTimersByTime(1000);
		await expect(w1).resolves.toEqual({ kind: "closed" });
		expect(FakeBroadcastChannel.channels.get("ponder-connectors")?.size ?? 0).toBe(0);

		// Expiry after 10 minutes
		const p2 = makePopup(false);
		const w2 = waitForSignIn(p2, { authorizeUrl: "https://auth.example/go" });
		vi.advanceTimersByTime(10 * 60_000);
		await expect(w2).resolves.toEqual({ kind: "closed" });

		// Abort while waiting
		const p3 = makePopup(false);
		const ac3 = new AbortController();
		const w3 = waitForSignIn(p3, { authorizeUrl: "https://auth.example/go", signal: ac3.signal });
		ac3.abort();
		await expect(w3).resolves.toEqual({ kind: "cancelled" });
		expect(p3.close).toHaveBeenCalledTimes(1);

		// Already-aborted signal
		const p4 = makePopup(false);
		const ac4 = new AbortController();
		ac4.abort();
		const w4 = waitForSignIn(p4, { authorizeUrl: "https://auth.example/go", signal: ac4.signal });
		await expect(w4).resolves.toEqual({ kind: "cancelled" });
		expect(p4.close).toHaveBeenCalledTimes(1);
	});
});
