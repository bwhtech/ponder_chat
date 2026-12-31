import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedThread } from "./thread-cache";

/**
 * A small IndexedDB: one database with object stores of key → value, answering each
 * request on a later task, as the real one does. `failNext` makes the next request fail,
 * `failCursor` the next cursor.
 */
class FakeRequest<T> {
	result!: T;
	onsuccess: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onupgradeneeded: (() => void) | null = null;
}

class FakeDatabase {
	stores = new Map<string, Map<IDBValidKey, unknown>>();
	failNext = false;
	failCursor = false;
	onversionchange: (() => void) | null = null;
	close = vi.fn();
	createObjectStore(name: string) {
		this.stores.set(name, new Map());
	}
	transaction(name: string, _mode: IDBTransactionMode) {
		return { objectStore: () => new FakeStore(this, name) };
	}
}

class FakeStore {
	constructor(
		private db: FakeDatabase,
		private name: string,
	) {}
	private get rows() {
		const rows = this.db.stores.get(this.name);
		if (!rows) throw new Error(`No store ${this.name}`);
		return rows;
	}
	private answer<T>(work: () => T) {
		const request = new FakeRequest<T>();
		const fail = this.db.failNext;
		this.db.failNext = false;
		setTimeout(() => {
			if (fail) return request.onerror?.();
			request.result = work();
			request.onsuccess?.();
		});
		return request;
	}
	get(key: IDBValidKey) {
		return this.answer(() => this.rows.get(key));
	}
	put(value: unknown, key: IDBValidKey) {
		return this.answer(() => (this.rows.set(key, structuredClone(value)), key));
	}
	delete(key: IDBValidKey) {
		return this.answer(() => void this.rows.delete(key));
	}
	openCursor() {
		const entries = [...this.rows.entries()];
		const request = new FakeRequest<{ primaryKey: IDBValidKey; value: unknown; continue: () => void } | null>();
		const fail = this.db.failCursor;
		this.db.failCursor = false;
		let index = 0;
		const step = () =>
			setTimeout(() => {
				if (fail) return request.onerror?.();
				const entry = entries[index++];
				request.result = entry ? { primaryKey: entry[0], value: entry[1], continue: step } : null;
				request.onsuccess?.();
			});
		step();
		return request;
	}
}

function fakeIndexedDb(db: FakeDatabase, { failOpen = false } = {}) {
	return {
		open: vi.fn((_name: string, _version: number) => {
			const request = new FakeRequest<FakeDatabase>();
			setTimeout(() => {
				if (failOpen) return request.onerror?.();
				request.result = db;
				if (!db.stores.size) request.onupgradeneeded?.();
				request.onsuccess?.();
			});
			return request;
		}),
	};
}

const messages = (text: string): UIMessage[] => [{ id: text, role: "user", parts: [{ type: "text", text }] }];
const thread = (text: string, fields: Partial<CachedThread> = {}): CachedThread => ({ messages: messages(text), running: false, etag: "e1", ...fields });
const settle = () => vi.runAllTimersAsync();

let db: FakeDatabase;
let cache: typeof import("./thread-cache");

async function freshPage() {
	vi.resetModules();
	cache = await import("./thread-cache");
}

beforeEach(async () => {
	vi.useFakeTimers();
	db = new FakeDatabase();
	vi.stubGlobal("indexedDB", fakeIndexedDb(db));
	await freshPage();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("threadFrom", () => {
	it("reads a thread from JSON", () => {
		expect(cache.threadFrom({ messages: messages("a"), running: true, failed: true, workspaceId: "w1" }, "etag")).toEqual({
			messages: messages("a"),
			running: true,
			failed: true,
			workspaceId: "w1",
			etag: "etag",
		});
		expect(cache.threadFrom({ messages: messages("a"), workspaceId: "" }, 5)).toEqual({ messages: messages("a"), running: false, failed: false, etag: null });
	});

	it("is undefined for anything else", () => {
		expect(cache.threadFrom(null, "e")).toBeUndefined();
		expect(cache.threadFrom({ messages: "x" }, "e")).toBeUndefined();
	});
});

describe("the cache in memory", () => {
	it("peeks and reads what was written", async () => {
		expect(cache.peekThread("t1")).toBeUndefined();
		cache.writeThread("t1", thread("a"));
		expect(cache.peekThread("t1")).toEqual(thread("a"));
		await expect(cache.readThread("t1")).resolves.toEqual(thread("a"));
		cache.forgetThread("t1");
		expect(cache.peekThread("t1")).toBeUndefined();
	});
});

describe("the cache in IndexedDB", () => {
	it("keeps threads for the next page", async () => {
		cache.writeThread("t1", thread("a", { workspaceId: "w" }));
		await settle();
		await freshPage();
		expect(cache.peekThread("t1")).toBeUndefined();
		const reading = cache.readThread("t1");
		await settle();
		await expect(reading).resolves.toEqual({ ...thread("a", { workspaceId: "w" }), failed: false });
		expect(cache.peekThread("t1")).toBeDefined();
	});

	it("reads nothing for a thread it does not have, or one of another shape", async () => {
		const missing = cache.readThread("none");
		await settle();
		await expect(missing).resolves.toBeUndefined();

		db.stores.get("threads")?.set("bad", { thread: { messages: "x" } });
		db.stores.get("threads")?.set("worse", "x");
		const bad = cache.readThread("bad");
		const worse = cache.readThread("worse");
		await settle();
		await expect(bad).resolves.toBeUndefined();
		await expect(worse).resolves.toBeUndefined();
	});

	it("prefers a copy written while IndexedDB answered", async () => {
		cache.writeThread("t1", thread("old"));
		await settle();
		await freshPage();
		const reading = cache.readThread("t1");
		cache.writeThread("t1", thread("new"));
		await settle();
		await expect(reading).resolves.toEqual(thread("new"));
	});

	it("gives nothing for a thread forgotten while IndexedDB answered", async () => {
		cache.writeThread("t1", thread("a"));
		await settle();
		await freshPage();
		const reading = cache.readThread("t1");
		cache.forgetThread("t1");
		await settle();
		await expect(reading).resolves.toBeUndefined();
		expect(db.stores.get("threads")?.has("t1")).toBe(false);
	});

	it("answers undefined when a request fails", async () => {
		cache.writeThread("t1", thread("a"));
		await settle();
		await freshPage();
		db.failNext = true;
		const reading = cache.readThread("t1");
		await settle();
		await expect(reading).resolves.toBeUndefined();
	});

	it("keeps the 30 threads opened last", async () => {
		for (let i = 0; i < 31; i++) {
			vi.setSystemTime(1_000 + i);
			cache.writeThread(`t${i}`, thread(String(i)));
			await settle();
		}
		await settle();
		const kept = db.stores.get("threads");
		expect(kept?.size).toBe(30);
		expect(kept?.has("t0")).toBe(false);
		expect(kept?.has("t30")).toBe(true);
		expect(cache.peekThread("t0")).toBeUndefined();
	});

	it("counts an entry with no time as the oldest", async () => {
		cache.writeThread("first", thread("a"));
		await settle();
		const rows = db.stores.get("threads");
		for (let i = 0; i < 29; i++) rows?.set(`x${i}`, { thread: {}, openedAt: 5_000 + i });
		rows?.set("timeless", "x");
		cache.writeThread("second", thread("b"));
		await settle();
		expect(rows?.has("timeless")).toBe(false);
		expect(rows?.size).toBe(30);
	});

	it("prunes nothing when the cursor fails", async () => {
		const rows = db.stores;
		cache.writeThread("first", thread("a"));
		await settle();
		for (let i = 0; i < 40; i++) rows.get("threads")?.set(`x${i}`, { thread: {}, openedAt: i });
		db.failCursor = true;
		cache.writeThread("second", thread("b"));
		await settle();
		expect(rows.get("threads")?.size).toBe(42);
	});
});

describe("without IndexedDB", () => {
	it("closes its connection when another tab clears the cache, then keeps threads in memory only", async () => {
		cache.writeThread("t1", thread("a"));
		await settle();
		db.onversionchange?.();
		expect(db.close).toHaveBeenCalledOnce();
		cache.writeThread("t2", thread("b"));
		await settle();
		expect(cache.peekThread("t2")).toEqual(thread("b"));
		expect(db.stores.get("threads")?.has("t2")).toBe(false);
	});

	it("keeps threads in memory only, when there is none", async () => {
		vi.stubGlobal("indexedDB", undefined);
		await freshPage();
		const reading = cache.readThread("t1");
		await settle();
		await expect(reading).resolves.toBeUndefined();
		cache.writeThread("t1", thread("a"));
		cache.forgetThread("t1");
		await settle();
		expect(cache.peekThread("t1")).toBeUndefined();
	});

	it("keeps threads in memory only, when it cannot open", async () => {
		vi.stubGlobal("indexedDB", fakeIndexedDb(db, { failOpen: true }));
		await freshPage();
		cache.writeThread("t1", thread("a"));
		await settle();
		expect(cache.peekThread("t1")).toEqual(thread("a"));
		expect(db.stores.size).toBe(0);
	});
});
