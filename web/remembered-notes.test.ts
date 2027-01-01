import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryOperation, MemorySave } from "./memory";

const mocks = vi.hoisted(() => ({
	fetchThreadSaves: vi.fn<(threadId: string, options: { wait?: boolean }) => Promise<MemorySave[]>>(() => Promise.resolve([])),
	undoSave: vi.fn<(id: number) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("./memory", () => mocks);

const { MEMORY_LABELS, canUndo, clearRememberedNotesCache, invalidateRememberedNotes, prefetchRememberedNotes, useRememberedNotes } = await import("./remembered-notes");

const op = (status: MemoryOperation["status"], op: MemoryOperation["op"] = "add"): MemoryOperation => ({ op, memoryId: "m", reason: "r", status });
function save(id: number, messageId: string | null, operations: MemoryOperation[], fields: Partial<MemorySave> = {}): MemorySave {
	return { id, threadId: "t", messageId, summary: "", operations, model: null, ok: true, error: null, createdAt: "", undoneAt: null, undoOf: null, ...fields };
}

afterEach(() => {
	clearRememberedNotesCache();
	vi.clearAllMocks();
});

describe("canUndo", () => {
	it("is true for a save with an applied change that was not undone", () => {
		expect(canUndo(save(1, "m", [op("skipped"), op("applied")]))).toBe(true);
		expect(canUndo(save(1, "m", [op("skipped")]))).toBe(false);
		expect(canUndo(save(1, "m", [op("applied")], { undoneAt: "now" }))).toBe(false);
		expect(canUndo(save(1, "m", [op("applied")], { undoOf: 3 }))).toBe(false);
	});
});

describe("useRememberedNotes", () => {
	it("groups the saves that changed something by message, oldest first", async () => {
		mocks.fetchThreadSaves.mockResolvedValueOnce([
			save(3, "a", [op("applied", "update")]),
			save(2, "b", [op("skipped")]),
			save(1, "a", [op("applied"), op("skipped", "forget")]),
			save(0, null, [op("applied")]),
		]);
		const notes = useRememberedNotes("t1");
		await notes.load();
		expect(mocks.fetchThreadSaves).toHaveBeenCalledWith("t1", { wait: false });
		expect([...notes.byMessage.value.keys()]).toEqual(["a"]);
		const forA = notes.byMessage.value.get("a") ?? [];
		expect(forA.map(({ save }) => save.id)).toEqual([1, 3]);
		expect(forA[0]?.operations).toEqual([op("applied")]);
		expect(notes.fresh.value.size).toBe(0);
	});

	it("marks only the saves that arrived after the first load as fresh", async () => {
		mocks.fetchThreadSaves.mockResolvedValueOnce([save(1, "a", [op("applied")])]);
		const notes = useRememberedNotes("t1");
		await notes.load();
		mocks.fetchThreadSaves.mockResolvedValueOnce([save(2, "b", [op("applied")]), save(1, "a", [op("applied")])]);
		await notes.load({ wait: true });
		expect(mocks.fetchThreadSaves).toHaveBeenLastCalledWith("t1", { wait: true });
		expect([...notes.fresh.value]).toEqual([2]);
	});

	it("undoes a save, then loads again, even when the undo fails", async () => {
		const notes = useRememberedNotes("t1");
		await notes.undo(save(4, "a", [op("applied")]));
		expect(mocks.undoSave).toHaveBeenCalledWith(4);
		expect(mocks.fetchThreadSaves).toHaveBeenCalledTimes(1);
		mocks.undoSave.mockRejectedValueOnce(new Error("No"));
		await expect(notes.undo(save(5, "a", [op("applied")]))).rejects.toThrow("No");
		expect(mocks.fetchThreadSaves).toHaveBeenCalledTimes(2);
	});

	it("reuses cached saves on revisit without re-fetching until invalidated", async () => {
		mocks.fetchThreadSaves.mockResolvedValueOnce([save(1, "a", [op("applied")])]);
		const first = useRememberedNotes("t-cached");
		await first.load();
		const second = useRememberedNotes("t-cached");
		await second.load();
		expect(mocks.fetchThreadSaves).toHaveBeenCalledTimes(1);
		expect(second.byMessage.value.get("a")?.map(({ save }) => save.id)).toEqual([1]);
	});

	describe("with other reads on their way", () => {
		const old = [save(1, "a", [op("applied")])];
		const newest = [save(2, "b", [op("applied")]), ...old];

		/** Holds each request until the test answers it, by whether it waits for the running save. */
		function holdRequests() {
			const waiting = Promise.withResolvers<MemorySave[]>();
			const plain = Promise.withResolvers<MemorySave[]>();
			mocks.fetchThreadSaves.mockImplementation((_threadId, { wait }) => (wait === true ? waiting.promise : plain.promise));
			return { waiting, plain };
		}
		const requested = (wait: boolean) => vi.waitFor(() => expect(mocks.fetchThreadSaves).toHaveBeenCalledWith("t1", { wait }));
		/** What a chat opened now shows. */
		async function reopened() {
			const notes = useRememberedNotes("t1");
			await notes.load();
			return [...notes.byMessage.value.keys()].sort();
		}

		afterEach(() => {
			mocks.fetchThreadSaves.mockImplementation(() => Promise.resolve([]));
		});

		it("shows and keeps the finished reply's save when the thread is invalidated meanwhile", async () => {
			const { waiting, plain } = holdRequests();
			plain.resolve([]);
			const notes = useRememberedNotes("t1");
			const loading = notes.load({ wait: true });
			invalidateRememberedNotes("t1");
			await requested(true);
			invalidateRememberedNotes("t1");
			waiting.resolve(newest);
			await loading;
			expect([...notes.byMessage.value.keys()].sort()).toEqual(["a", "b"]);
			expect(await reopened()).toEqual(["a", "b"]);
		});

		it("waits for the save even when a prefetch that does not is on its way, and keeps the newer answer", async () => {
			const { waiting, plain } = holdRequests();
			prefetchRememberedNotes("t1");
			await requested(false);
			const notes = useRememberedNotes("t1");
			const loading = notes.load({ wait: true });
			await requested(true);
			waiting.resolve(newest);
			await loading;
			plain.resolve(old);
			await plain.promise;
			expect([...notes.byMessage.value.keys()].sort()).toEqual(["a", "b"]);
			expect(await reopened()).toEqual(["a", "b"]);
		});

		it("gives a first load the newer answer when its own read is dropped", async () => {
			const { waiting } = holdRequests();
			const notes = useRememberedNotes("t1");
			const first = notes.load();
			await requested(false);
			const loading = notes.load({ wait: true });
			waiting.resolve(newest);
			await Promise.all([first, loading]);
			expect([...notes.byMessage.value.keys()].sort()).toEqual(["a", "b"]);
		});

		it("does not fill a cleared cache from a request that started before", async () => {
			const { waiting, plain } = holdRequests();
			plain.resolve([]);
			const loading = useRememberedNotes("t1").load({ wait: true });
			await requested(true);
			clearRememberedNotesCache();
			waiting.resolve(newest);
			await loading;
			expect(await reopened()).toEqual([]);
		});

		it("does not read again for a load that a clear cancelled", async () => {
			holdRequests();
			const loading = useRememberedNotes("t1").load();
			await requested(false);
			clearRememberedNotesCache();
			await expect(loading).rejects.toThrow("CancelledError");
		});
	});

	it("labels each operation", () => {
		expect(MEMORY_LABELS).toEqual({ add: "Remembered", update: "Updated memory", forget: "Forgot" });
	});
});
