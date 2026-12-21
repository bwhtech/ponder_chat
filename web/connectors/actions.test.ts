import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, SignInMessage } from "./api";
import type { SignInEnd } from "./sign-in";

const toastMocks = {
	info: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
};
type DangerArgs = { onConfirm?: () => void | Promise<void>; onCancel?: () => void };
const dangerMock = vi.fn<(args: DangerArgs) => void>();
const apiMocks = {
	loadConnectors: vi.fn(),
	removeConnector: vi.fn(),
	startSignIn: vi.fn(),
};
const signInMocks = {
	openSignInWindow: vi.fn(),
	goToSignIn: vi.fn(),
	waitForSignIn: vi.fn(),
};

vi.mock("../toasts", () => ({ toast: toastMocks }));
vi.mock("../dialogs", () => ({ dialog: { danger: (args: DangerArgs) => dangerMock(args) } }));
vi.mock("./api", () => apiMocks);
vi.mock("./sign-in", () => signInMocks);

function makeConnector(overrides: Partial<Connector> = {}): Connector {
	return {
		id: "c1",
		name: "Linear",
		url: "https://mcp.linear.app",
		host: "mcp.linear.app",
		icon: null,
		transport: "http",
		auth: "oauth",
		status: "needs_sign_in",
		enabled: true,
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		createdAt: "2026-01-01T00:00:00Z",
		tools: [],
		skills: [],
		...overrides,
	};
}

function makePopup(closed = false) {
	return {
		closed,
		focus: vi.fn(),
		close: vi.fn(),
	} as unknown as Window;
}

beforeEach(() => {
	vi.resetModules();
	toastMocks.info.mockReset();
	toastMocks.success.mockReset();
	toastMocks.error.mockReset();
	dangerMock.mockReset();
	apiMocks.loadConnectors.mockReset();
	apiMocks.removeConnector.mockReset();
	apiMocks.startSignIn.mockReset();
	signInMocks.openSignInWindow.mockReset();
	signInMocks.goToSignIn.mockReset();
	signInMocks.waitForSignIn.mockReset();
});

describe("web/connectors/actions", () => {
	it("completes popup sign-in, refreshes connectors, and handles loadConnectors failure gracefully", async () => {
		const { signInAgain } = await import("./actions");
		const popup = makePopup(false);
		signInMocks.openSignInWindow.mockReturnValue(popup);
		apiMocks.startSignIn.mockResolvedValue({ authorizeUrl: "https://auth.example/1" });
		signInMocks.waitForSignIn.mockResolvedValue({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: true, id: "c1" },
		} satisfies SignInEnd);
		apiMocks.loadConnectors.mockRejectedValue(new Error("reload failed"));

		await signInAgain(makeConnector());

		expect(signInMocks.goToSignIn).toHaveBeenCalledWith(popup, "https://auth.example/1");
		expect(toastMocks.info).toHaveBeenCalledWith("Sign in to Linear in the new window.");
		expect(apiMocks.loadConnectors).toHaveBeenCalledTimes(1);
		expect(toastMocks.success).toHaveBeenCalledWith("Signed in to Linear");
	});

	it("focuses existing open popup on second click and shows error when sign-in message fails", async () => {
		const { signInAgain } = await import("./actions");
		const popup = makePopup(false);
		let resolveWait!: (end: SignInEnd) => void;
		signInMocks.openSignInWindow.mockReturnValue(popup);
		apiMocks.startSignIn.mockResolvedValue({ authorizeUrl: "https://auth.example/2" });
		signInMocks.waitForSignIn.mockReturnValue(
			new Promise<SignInEnd>((resolve) => {
				resolveWait = resolve;
			}),
		);

		const first = signInAgain(makeConnector());
		await Promise.resolve();

		// Second click focuses existing popup and does not call startSignIn again
		await signInAgain(makeConnector());
		expect(popup.focus).toHaveBeenCalledTimes(1);
		expect(apiMocks.startSignIn).toHaveBeenCalledTimes(1);

		resolveWait({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: false, error: "Access denied" },
		});
		await first;
		expect(toastMocks.error).toHaveBeenCalledWith("Access denied");

		// Fallback error message when message.error is missing
		signInMocks.waitForSignIn.mockResolvedValueOnce({
			kind: "answered",
			message: { type: "ponder:connector-sign-in", ok: false },
		});
		await signInAgain(makeConnector());
		expect(toastMocks.error).toHaveBeenCalledWith("The sign-in did not finish.");
	});

	it("handles closed popup with late answer and aborts previous listener on retry", async () => {
		const { signInAgain } = await import("./actions");
		const popup1 = makePopup(false);
		let capturedSignal1!: AbortSignal;
		let capturedOnLate!: (message: SignInMessage) => void;

		signInMocks.openSignInWindow.mockReturnValueOnce(popup1);
		apiMocks.startSignIn.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/3" });
		signInMocks.waitForSignIn.mockImplementationOnce((_p: Window, opts: { signal: AbortSignal; onLate: (msg: SignInMessage) => void }) => {
			capturedSignal1 = opts.signal;
			capturedOnLate = opts.onLate;
			return Promise.resolve({ kind: "closed" } satisfies SignInEnd);
		});

		await signInAgain(makeConnector());
		expect(capturedSignal1.aborted).toBe(false);

		// Late callback succeeds
		apiMocks.loadConnectors.mockResolvedValueOnce(undefined);
		capturedOnLate({ type: "ponder:connector-sign-in", ok: true, id: "c1" });
		await Promise.resolve();
		await Promise.resolve();
		expect(toastMocks.success).toHaveBeenCalledWith("Signed in to Linear");

		// Marking popup1 closed allows a new sign-in which aborts popup1's signal
		(popup1 as unknown as { closed: boolean }).closed = true;
		const popup2 = makePopup(false);
		signInMocks.openSignInWindow.mockReturnValueOnce(popup2);
		apiMocks.startSignIn.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/4" });
		signInMocks.waitForSignIn.mockResolvedValueOnce({ kind: "cancelled" } satisfies SignInEnd);

		await signInAgain(makeConnector());
		expect(capturedSignal1.aborted).toBe(true);
	});

	it("handles same-tab sign-in (null popup), abort during startSignIn, and thrown errors", async () => {
		const { signInAgain } = await import("./actions");
		// Error case with Error instance
		const popup1 = makePopup(false);
		signInMocks.openSignInWindow.mockReturnValueOnce(popup1);
		apiMocks.startSignIn.mockRejectedValueOnce(new Error("OAuth broken"));
		await signInAgain(makeConnector());
		expect(popup1.close).toHaveBeenCalledTimes(1);
		expect(toastMocks.error).toHaveBeenCalledWith("OAuth broken");

		// Error case with non-Error
		const popup2 = makePopup(false);
		signInMocks.openSignInWindow.mockReturnValueOnce(popup2);
		apiMocks.startSignIn.mockRejectedValueOnce("unexpected");
		await signInAgain(makeConnector());
		expect(toastMocks.error).toHaveBeenCalledWith("The sign-in did not start.");

		// Abort during startSignIn when popup closes and a new attempt begins
		const popup3 = makePopup(false);
		let resolveStart!: (value: { authorizeUrl: string }) => void;
		signInMocks.openSignInWindow.mockReturnValueOnce(popup3);
		apiMocks.startSignIn.mockReturnValueOnce(
			new Promise<{ authorizeUrl: string }>((resolve) => {
				resolveStart = resolve;
			}),
		);
		const pendingAttempt = signInAgain(makeConnector());
		(popup3 as unknown as { closed: boolean }).closed = true;

		// Same-tab attempt (popup = null) aborts popup3's attempt
		signInMocks.openSignInWindow.mockReturnValueOnce(null);
		apiMocks.startSignIn.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/same-tab" });
		await signInAgain(makeConnector());
		expect(signInMocks.goToSignIn).toHaveBeenCalledWith(null, "https://auth.example/same-tab");
		expect(signInMocks.waitForSignIn).not.toHaveBeenCalled();

		resolveStart({ authorizeUrl: "https://auth.example/aborted" });
		await pendingAttempt;
		expect(signInMocks.goToSignIn).not.toHaveBeenCalledWith(popup3, "https://auth.example/aborted");
	});

	it("confirmRemove resolves true on confirm and false on cancel", async () => {
		const { confirmRemove } = await import("./actions");
		const connector = makeConnector({ id: "c9", name: "GitHub" });

		dangerMock.mockImplementationOnce((args) => {
			void args.onConfirm?.();
		});
		apiMocks.removeConnector.mockResolvedValueOnce(undefined);
		await expect(confirmRemove(connector)).resolves.toBe(true);
		expect(apiMocks.removeConnector).toHaveBeenCalledWith("c9");
		expect(toastMocks.success).toHaveBeenCalledWith("Removed GitHub");

		dangerMock.mockImplementationOnce((args) => {
			args.onCancel?.();
		});
		await expect(confirmRemove(connector)).resolves.toBe(false);
	});
});
