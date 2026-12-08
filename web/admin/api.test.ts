import { afterEach, describe, expect, it, vi } from "vitest";

const $get = vi.hoisted(() => vi.fn<() => Promise<{ status: number; ok: boolean; json: () => Promise<unknown> }>>());
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), client: { api: { me: { $get }, admin: {} } } }));

const { ApiError, loadViewer, unwrap } = await import("./api");

afterEach(() => $get.mockReset());

const answer = (status: number, body: unknown = {}) => ({ status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) });

describe("loadViewer", () => {
	it("returns who is signed in", async () => {
		$get.mockResolvedValue(answer(200, { user: { id: "u1" } }));
		await expect(loadViewer()).resolves.toEqual({ user: { id: "u1" } });
	});

	it("is null when signed out", async () => {
		$get.mockResolvedValue(answer(401));
		await expect(loadViewer()).resolves.toBeNull();
		$get.mockResolvedValue(answer(403));
		await expect(loadViewer()).resolves.toBeNull();
	});

	it("throws when the server fails", async () => {
		$get.mockResolvedValue(answer(502));
		await expect(loadViewer()).rejects.toThrow("The server answered 502.");
	});

	it("re-exports the API's helpers", () => {
		expect(typeof unwrap).toBe("function");
		expect(new ApiError("x", 400).status).toBe(400);
	});
});
