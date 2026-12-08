import { describe, expect, it, vi } from "vitest";
import { once } from "./once";

describe("once", () => {
	it("calls the loader the first time only and shares its promise", async () => {
		const load = vi.fn(() => Promise.resolve(42));
		const get = once(load);
		const first = get();
		const second = get();
		expect(first).toBe(second);
		expect(await first).toBe(42);
		expect(await get()).toBe(42);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("tries again after a failed load", async () => {
		const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("ok");
		const get = once(load);
		await expect(get()).rejects.toThrow("offline");
		expect(await get()).toBe("ok");
		expect(await get()).toBe("ok");
		expect(load).toHaveBeenCalledTimes(2);
	});
});
