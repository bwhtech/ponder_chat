import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInMessage } from "./api";
import type { SharedConnector } from "./shared";
import type { SignInEnd } from "./sign-in";

const toastMocks = {
	info: vi.fn<(message: string) => void>(),
	success: vi.fn<(message: string) => void>(),
	error: vi.fn<(message: string) => void>(),
};
const signInMocks = {
	openSignInWindow: vi.fn<() => Window | null>(),
	goToSignIn: vi.fn<(popup: Window | null, url: string) => void>(),
	waitForSignIn: vi.fn<(popup: Window, options: { authorizeUrl: string; id?: string; signal: AbortSignal; onLate: (msg: SignInMessage) => void }) => Promise<SignInEnd>>(),
};

vi.mock("../toasts", () => ({ toast: toastMocks }));
vi.mock("./sign-in", () => signInMocks);

function makeSharedConnector(overrides: Partial<SharedConnector> = {}): SharedConnector {
	return {
		id: "sc-1",
		scope: "workspace",
		workspaceId: "w-1",
		name: "Linear",
		url: "https://mcp.linear.app/mcp",
		host: "mcp.linear.app",
		transport: "http",
		auth: "oauth",
		headerNames: [],
		oauthClientId: null,
		serverName: "linear",
		icon: null,
		createdAt: "2026-12-01T00:00:00Z",
		status: "not_connected",
		connectionId: null,
		enabled: true,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		tools: [],
		...overrides,
	};
}

function makePopup(closed = false) {
	const state = {
		closed,
		focus: vi.fn(),
		close: vi.fn(),
	};
	return { state, window: state as unknown as Window };
}

beforeEach(() => {
	vi.resetModules();
	toastMocks.info.mockReset();
	toastMocks.success.mockReset();
	toastMocks.error.mockReset();
	signInMocks.openSignInWindow.mockReset();
	signInMocks.goToSignIn.mockReset();
	signInMocks.waitForSignIn.mockReset();
});

describe("web/connectors/shared runSharedOAuthSignIn", () => {
	it("navigates the popup, reloads fresh connectors on success, and tolerates reload errors", async () => {
		const { runSharedOAuthSignIn } = await import("./shared");
		const popup = makePopup();
		const fresh = [makeSharedConnector({ status: "connected", connectionId: "conn-1" })];
		const onUpdated = vi.fn<(items: SharedConnector[]) => void>();

		signInMocks.openSignInWindow.mockReturnValueOnce(popup.window);
		signInMocks.waitForSignIn.mockResolvedValueOnce({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: true, id: "conn-1" },
		});

		const ok = await runSharedOAuthSignIn({
			key: "workspace:w-1:sc-1",
			connector: makeSharedConnector(),
			start: async () => "https://auth.example/start",
			reload: async () => fresh,
			onUpdated,
		});

		expect(ok).toBe(true);
		expect(signInMocks.goToSignIn).toHaveBeenCalledWith(popup.window, "https://auth.example/start");
		expect(toastMocks.info).toHaveBeenCalledWith("Authenticate with Linear in the new window.");
		expect(onUpdated).toHaveBeenCalledWith(fresh);
		expect(toastMocks.success).toHaveBeenCalledWith("Authenticated with Linear");

		// Reload failing still marks authentication successful and lets focus refresh later.
		const popup2 = makePopup();
		signInMocks.openSignInWindow.mockReturnValueOnce(popup2.window);
		signInMocks.waitForSignIn.mockResolvedValueOnce({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: true, id: "conn-1" },
		});
		const okAfterReloadError = await runSharedOAuthSignIn({
			key: "workspace:w-1:sc-1",
			connector: makeSharedConnector({ connectionId: "conn-1" }),
			start: async () => "https://auth.example/start-2",
			reload: async () => {
				throw new Error("temporary network error");
			},
		});
		expect(okAfterReloadError).toBe(true);
		expect(toastMocks.success).toHaveBeenCalledWith("Authenticated with Linear");
	});

	it("focuses the existing open popup for the same key and reports failed sign-in responses", async () => {
		const { runSharedOAuthSignIn } = await import("./shared");
		const popup = makePopup();
		let resolveWait!: (end: SignInEnd) => void;
		signInMocks.openSignInWindow.mockReturnValue(popup.window);
		signInMocks.waitForSignIn.mockReturnValueOnce(
			new Promise<SignInEnd>((resolve) => {
				resolveWait = resolve;
			}),
		);

		const first = runSharedOAuthSignIn({
			key: "workspace:w-1:sc-1",
			connector: makeSharedConnector(),
			start: async () => "https://auth.example/1",
			reload: async () => [],
		});
		await Promise.resolve();

		const duplicate = await runSharedOAuthSignIn({
			key: "workspace:w-1:sc-1",
			connector: makeSharedConnector(),
			start: async () => "https://auth.example/should-not-run",
			reload: async () => [],
		});
		expect(duplicate).toBe(false);
		expect(popup.state.focus).toHaveBeenCalled();

		resolveWait({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: false, error: "Access denied" },
		});
		expect(await first).toBe(false);
		expect(toastMocks.error).toHaveBeenCalledWith("Access denied");

		// Missing error field falls back to a clear message.
		signInMocks.waitForSignIn.mockResolvedValueOnce({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: false },
		});
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-1",
				connector: makeSharedConnector(),
				start: async () => "https://auth.example/2",
				reload: async () => [],
			}),
		).toBe(false);
		expect(toastMocks.error).toHaveBeenCalledWith("Authentication did not finish.");
	});

	it("handles late messages after popup close, aborts previous attempt for another key, and cleans up on errors", async () => {
		const { runSharedOAuthSignIn } = await import("./shared");
		const popup1 = makePopup();
		let signal1!: AbortSignal;
		let onLate1!: (msg: SignInMessage) => void;
		const onUpdated = vi.fn<(items: SharedConnector[]) => void>();

		signInMocks.openSignInWindow.mockReturnValueOnce(popup1.window);
		signInMocks.waitForSignIn.mockImplementationOnce((_p, opts) => {
			signal1 = opts.signal;
			onLate1 = opts.onLate;
			return Promise.resolve({ kind: "closed" });
		});

		const closedResult = await runSharedOAuthSignIn({
			key: "workspace:w-1:sc-1",
			connector: makeSharedConnector(),
			start: async () => "https://auth.example/late",
			reload: async () => [makeSharedConnector({ status: "connected" })],
			onUpdated,
		});
		expect(closedResult).toBe(false);
		expect(signal1.aborted).toBe(false);

		onLate1({ type: "ponder:connector-sign-in", ok: true, id: "conn-1" });
		await Promise.resolve();
		await Promise.resolve();
		expect(onUpdated).toHaveBeenCalled();

		// Starting a different connector aborts the earlier attempt's signal.
		const popup2 = makePopup();
		signInMocks.openSignInWindow.mockReturnValueOnce(popup2.window);
		signInMocks.waitForSignIn.mockResolvedValueOnce({ kind: "cancelled" });
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-2",
				connector: makeSharedConnector({ id: "sc-2", name: "Zendesk" }),
				start: async () => "https://auth.example/other",
				reload: async () => [],
			}),
		).toBe(false);
		expect(signal1.aborted).toBe(true);

		// Same-tab redirect (null popup) navigates without waiting for a popup message.
		signInMocks.openSignInWindow.mockReturnValueOnce(null);
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-3",
				connector: makeSharedConnector({ id: "sc-3" }),
				start: async () => "https://auth.example/mobile",
				reload: async () => [],
			}),
		).toBe(false);
		expect(signInMocks.goToSignIn).toHaveBeenCalledWith(null, "https://auth.example/mobile");

		// The page that asked was left before the address came: this tab stays where the person went.
		signInMocks.goToSignIn.mockClear();
		signInMocks.openSignInWindow.mockReturnValueOnce(null);
		const leaving = new AbortController();
		const started = runSharedOAuthSignIn({
			key: "workspace:w-1:sc-5",
			connector: makeSharedConnector({ id: "sc-5" }),
			start: async () => {
				leaving.abort();
				return "https://auth.example/late";
			},
			reload: async () => [],
			signal: leaving.signal,
		});
		expect(await started).toBe(false);
		expect(signInMocks.goToSignIn).not.toHaveBeenCalled();
		// Back on the page, a new tap for the same connector starts again.
		signInMocks.openSignInWindow.mockReturnValueOnce(null);
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-5",
				connector: makeSharedConnector({ id: "sc-5" }),
				start: async () => "https://auth.example/again",
				reload: async () => [],
			}),
		).toBe(false);
		expect(signInMocks.goToSignIn).toHaveBeenCalledWith(null, "https://auth.example/again");

		// Errors thrown by start() close the popup and show an error toast.
		const popup3 = makePopup();
		signInMocks.openSignInWindow.mockReturnValueOnce(popup3.window);
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-4",
				connector: makeSharedConnector({ id: "sc-4" }),
				start: async () => {
					throw new Error("Server unreachable");
				},
				reload: async () => [],
			}),
		).toBe(false);
		expect(popup3.state.close).toHaveBeenCalled();
		expect(toastMocks.error).toHaveBeenCalledWith("Server unreachable");

		// Non-Error throws use fallback copy.
		const popup4 = makePopup();
		signInMocks.openSignInWindow.mockReturnValueOnce(popup4.window);
		expect(
			await runSharedOAuthSignIn({
				key: "workspace:w-1:sc-5",
				connector: makeSharedConnector({ id: "sc-5" }),
				start: async () => {
					throw "boom";
				},
				reload: async () => [],
			}),
		).toBe(false);
		expect(toastMocks.error).toHaveBeenCalledWith("Authentication did not start.");

		// Aborted while start() is still pending exits cleanly without navigating.
		const popup5 = makePopup();
		let resolvePending!: (url: string) => void;
		signInMocks.openSignInWindow.mockReturnValueOnce(popup5.window);
		const pending = runSharedOAuthSignIn({
			key: "workspace:w-1:sc-6",
			connector: makeSharedConnector({ id: "sc-6" }),
			start: () =>
				new Promise<string>((resolve) => {
					resolvePending = resolve;
				}),
			reload: async () => [],
		});
		signInMocks.openSignInWindow.mockReturnValueOnce(null);
		await runSharedOAuthSignIn({
			key: "workspace:w-1:sc-7",
			connector: makeSharedConnector({ id: "sc-7" }),
			start: async () => "https://auth.example/override",
			reload: async () => [],
		});
		resolvePending("https://auth.example/aborted");
		expect(await pending).toBe(false);
		expect(signInMocks.goToSignIn).not.toHaveBeenCalledWith(popup5.window, "https://auth.example/aborted");
	});
});
