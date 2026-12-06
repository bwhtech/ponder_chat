import { describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({
	success: vi.fn((_message: string) => undefined),
	error: vi.fn((_message: string) => undefined),
	warning: vi.fn((_message: string) => undefined),
	info: vi.fn((_message: string) => undefined),
}));
vi.mock("./toasts-host", () => ({ toast, ToastsHost: {} }));

const toasts = await import("./toasts");
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe("toast", () => {
	it("waits for the host, then shows each kind", async () => {
		expect(toasts.toastsWanted.value).toBe(false);
		toasts.toast.success("Saved");
		toasts.toast.error("Failed");
		toasts.toast.warning("Careful");
		toasts.toast.info("FYI");
		expect(toasts.toastsWanted.value).toBe(true);
		await flush();
		expect(toast.success).not.toHaveBeenCalled();
		toasts.toastsListen();
		await flush();
		expect(toast.success).toHaveBeenCalledWith("Saved");
		expect(toast.error).toHaveBeenCalledWith("Failed");
		expect(toast.warning).toHaveBeenCalledWith("Careful");
		expect(toast.info).toHaveBeenCalledWith("FYI");
	});

	it("loads the host's module once", async () => {
		expect(await toasts.loadToasts()).toBe(await toasts.loadToasts());
	});
});
