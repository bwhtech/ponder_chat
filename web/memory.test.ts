import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const call = (body: unknown = {}) => vi.fn((_input?: unknown) => Promise.resolve(body));
	return {
		unwrap: vi.fn((call: Promise<unknown>, _failure?: string) => call),
		get: call({ enabled: true }),
		saves: call({ saves: [{ id: 1 }] }),
		patch: call(),
		remove: call(),
		undo: call(),
	};
});
vi.mock("./api", () => ({
	unwrap: mocks.unwrap,
	client: {
		api: {
			memory: { $get: mocks.get, ":id": { $patch: mocks.patch, $delete: mocks.remove }, saves: { ":id": { undo: { $post: mocks.undo } } } },
			threads: { ":id": { memory: { $get: mocks.saves } } },
		},
	},
}));

const memory = await import("./memory");

afterEach(() => vi.clearAllMocks());

describe("memory API", () => {
	it("loads the overview", async () => {
		await expect(memory.fetchMemory()).resolves.toEqual({ enabled: true });
		expect(mocks.unwrap).toHaveBeenCalledWith(expect.any(Promise), "Memory could not be loaded.");
	});

	it("loads a thread's saves, waiting when asked", async () => {
		await expect(memory.fetchThreadSaves("t/1")).resolves.toEqual([{ id: 1 }]);
		expect(mocks.saves).toHaveBeenLastCalledWith({ param: { id: "t%2F1" }, query: { wait: undefined } });
		await memory.fetchThreadSaves("t1", { wait: true });
		expect(mocks.saves).toHaveBeenLastCalledWith({ param: { id: "t1" }, query: { wait: "1" } });
	});

	it("gives no saves when they cannot load", async () => {
		mocks.saves.mockRejectedValueOnce(new Error("offline"));
		await expect(memory.fetchThreadSaves("t1")).resolves.toEqual([]);
	});

	it("changes, forgets and undoes", async () => {
		await memory.updateMemory("m 1", "New text");
		expect(mocks.patch).toHaveBeenCalledWith({ param: { id: "m%201" }, json: { text: "New text" } });
		await memory.forgetMemory("m1");
		expect(mocks.remove).toHaveBeenCalledWith({ param: { id: "m1" } });
		await memory.undoSave(7);
		expect(mocks.undo).toHaveBeenCalledWith({ param: { id: "7" } });
		expect(mocks.unwrap.mock.calls.map(([, failure]) => failure)).toEqual(["The memory could not be changed.", "The memory could not be forgotten.", "This could not be undone."]);
	});

	it("labels each kind", () => {
		expect(memory.KIND_LABELS).toEqual({ fact: "About you", project: "Project", preference: "Preference" });
		expect(typeof memory.canUndo).toBe("function");
	});
});
