import type { ClientResponse } from "hono/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const real = vi.hoisted(() => ({
	api: {
		me: { $get: (...args: unknown[]) => Promise.resolve({ called: "me", args }) },
		threads: { ":id": { $get: (...args: unknown[]) => Promise.resolve({ called: "thread", args }) } },
	},
}));
const hc = vi.hoisted(() => vi.fn((_base: string) => real));
vi.mock("./api-client", () => ({ hc }));

const { ApiError, client, unwrap } = await import("./api");

type Json = { ok: true };
function response(body: unknown, status: number, raw = false) {
	const text = raw ? String(body) : JSON.stringify(body);
	return new Response(text, { status }) as unknown as ClientResponse<Json, 200, "json">;
}

afterEach(() => vi.clearAllMocks());

describe("client", () => {
	it("calls the real client at the noted path, loading it once", async () => {
		const call = client.api.me.$get as unknown as (...args: unknown[]) => Promise<unknown>;
		await expect(call()).resolves.toEqual({ called: "me", args: [] });
		const thread = client.api.threads[":id"].$get as unknown as (...args: unknown[]) => Promise<unknown>;
		await expect(thread({ param: { id: "1" } })).resolves.toEqual({ called: "thread", args: [{ param: { id: "1" } }] });
		expect(hc).toHaveBeenCalledTimes(1);
		expect(hc).toHaveBeenCalledWith("/");
	});

	it("is not a promise", () => {
		expect((client.api as unknown as { then?: unknown }).then).toBeUndefined();
	});
});

describe("unwrap", () => {
	it("returns the JSON of a success, from a promise or a response", async () => {
		await expect(unwrap(response({ ok: true }, 200))).resolves.toEqual({ ok: true });
		await expect(unwrap(Promise.resolve(response({ ok: true }, 200)))).resolves.toEqual({ ok: true });
	});

	it("throws the server's message with the status and its errors", async () => {
		const error = await unwrap(response({ error: "Nope", errors: ["a", 2] }, 400), "Fallback").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ message: "Nope", status: 400, errors: ["a", "2"] });
	});

	it("uses the failure when the server sent no message", async () => {
		await expect(unwrap(response({}, 404), "Not found here")).rejects.toMatchObject({ message: "Not found here", status: 404, errors: [] });
	});

	it("prefers the failure on a 500, then the server's message", async () => {
		await expect(unwrap(response({ error: "Unexpected" }, 500), "Saving failed")).rejects.toThrow("Saving failed");
		await expect(unwrap(response({ error: "Unexpected" }, 500))).rejects.toThrow("Unexpected");
	});

	it("says something went wrong with no message at all, even for a body that is not JSON", async () => {
		await expect(unwrap(response("<html>", 502, true))).rejects.toThrow("Something went wrong (502).");
	});
});

describe("ApiError", () => {
	it("keeps only a list of errors", () => {
		expect(new ApiError("x", 400).errors).toEqual([]);
		expect(new ApiError("x", 400, "not a list").errors).toEqual([]);
		expect(new ApiError("x", 422, ["one"]).errors).toEqual(["one"]);
	});
});
