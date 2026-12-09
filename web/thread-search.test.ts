import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";

const search = vi.hoisted(() => vi.fn<(input: { query: { q: string } }) => Promise<{ threads: { id: string }[] }>>());
vi.mock("./api", () => ({ unwrap: (call: Promise<unknown>) => call, client: { api: { threads: { search: { $get: search } } } } }));

const { excerptPieces, useThreadSearch } = await import("./thread-search");

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function typed(query: { value: string }, text: string) {
	query.value = text;
	await nextTick();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	search.mockReset();
});

describe("useThreadSearch", () => {
	it("asks a moment after the person stops typing", async () => {
		search.mockResolvedValue({ threads: [{ id: "t1" }] });
		const query = ref("");
		const { hits, searching, failed } = useThreadSearch(query);
		await typed(query, "pla");
		await typed(query, "plan");
		expect(searching.value).toBe(true);
		await vi.advanceTimersByTimeAsync(199);
		expect(search).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(search).toHaveBeenCalledTimes(1);
		expect(search).toHaveBeenCalledWith({ query: { q: "plan" } });
		expect(hits.value).toEqual([{ id: "t1" }]);
		expect(searching.value).toBe(false);
		expect(failed.value).toBe(false);
	});

	it("clears for an empty query", async () => {
		search.mockResolvedValue({ threads: [{ id: "t1" }] });
		const query = ref("");
		const { hits, searching } = useThreadSearch(query);
		await typed(query, "plan");
		await vi.advanceTimersByTimeAsync(200);
		await typed(query, "   ");
		expect(hits.value).toEqual([]);
		expect(searching.value).toBe(false);
	});

	it("flags a failure, and clears it with the next question", async () => {
		search.mockRejectedValue(new Error("offline"));
		const query = ref("");
		const { failed, searching } = useThreadSearch(query);
		await typed(query, "plan");
		await vi.advanceTimersByTimeAsync(200);
		expect(failed.value).toBe(true);
		expect(searching.value).toBe(false);
		await typed(query, "plans");
		expect(failed.value).toBe(false);
	});

	it("drops an answer to an older question", async () => {
		const first = deferred<{ threads: { id: string }[] }>();
		const second = deferred<{ threads: { id: string }[] }>();
		search.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const query = ref("");
		const { hits, searching, failed } = useThreadSearch(query);
		await typed(query, "a");
		await vi.advanceTimersByTimeAsync(200);
		await typed(query, "ab");
		await vi.advanceTimersByTimeAsync(200);
		first.resolve({ threads: [{ id: "old" }] });
		await vi.advanceTimersByTimeAsync(0);
		expect(hits.value).toEqual([]);
		expect(searching.value).toBe(true);
		second.resolve({ threads: [{ id: "new" }] });
		await vi.advanceTimersByTimeAsync(0);
		expect(hits.value).toEqual([{ id: "new" }]);
		expect(searching.value).toBe(false);

		const third = deferred<{ threads: { id: string }[] }>();
		search.mockReturnValueOnce(third.promise);
		await typed(query, "abc");
		await vi.advanceTimersByTimeAsync(200);
		await typed(query, "");
		third.reject(new Error("late"));
		await vi.advanceTimersByTimeAsync(0);
		expect(failed.value).toBe(false);
	});
});

describe("excerptPieces", () => {
	it("splits an excerpt at the marked words", () => {
		expect(excerptPieces("a \uE000plan\uE001 for \uE000plans\uE001")).toEqual([
			{ text: "a ", match: false },
			{ text: "plan", match: true },
			{ text: " for ", match: false },
			{ text: "plans", match: true },
		]);
	});

	it("keeps plain text whole", () => {
		expect(excerptPieces("no match")).toEqual([{ text: "no match", match: false }]);
		expect(excerptPieces("")).toEqual([]);
	});
});
