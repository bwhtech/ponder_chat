import { describe, expect, it, vi } from "vitest";

const Alert = vi.hoisted(() => ({ name: "Alert" }));
const OutOfCredits = vi.hoisted(() => ({ name: "OutOfCredits" }));
vi.mock("./alert", () => ({ Alert }));
vi.mock("./OutOfCredits.vue", () => ({ default: OutOfCredits }));

const lazy = await import("./lazy-alert");

type Async = { __asyncLoader: () => Promise<unknown> };
const loader = (component: unknown) => (component as Async).__asyncLoader;

describe("lazy-alert", () => {
	it("loads frappe-ui's Alert on first use", async () => {
		await expect(loader(lazy.Alert)()).resolves.toBe(Alert);
	});

	it("loads the out-of-credits notice on first use", async () => {
		await expect(loader(lazy.OutOfCredits)()).resolves.toEqual({ default: OutOfCredits });
	});
});
