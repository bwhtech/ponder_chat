// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import type { ThreadSummary } from "./threads";

type ListAnswer = { ok: boolean; json: () => Promise<{ threads: ThreadSummary[] }> };
type ListInput = { query: { workspace?: string } };

const mocks = vi.hoisted(() => ({
	fromBoot: vi.fn<(key: string) => unknown>(() => undefined),
	list: vi.fn<(input: ListInput) => Promise<ListAnswer>>(),
	patch: vi.fn((_input: unknown) => Promise.resolve({})),
	trash: vi.fn((_input: unknown) => Promise.resolve({})),
	restore: vi.fn((_input: unknown) => Promise.resolve({})),
	read: vi.fn((_input: unknown) => Promise.resolve({})),
	openWorkspaceKey: { value: "x" },
	openDashboardKey: { value: "" },
}));
vi.mock("./boot", () => ({ fromBoot: mocks.fromBoot }));
vi.mock("./api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	client: { api: { threads: { $get: mocks.list, ":id": { $patch: mocks.patch, $delete: mocks.trash, read: { $post: mocks.read }, restore: { $post: mocks.restore } } } } },
}));
vi.mock("./workspaces/store", () => ({ openWorkspaceKey: mocks.openWorkspaceKey, openDashboardKey: mocks.openDashboardKey }));

type Threads = typeof import("./threads");
let threads: Threads;
let cache: typeof import("./thread-cache");
let workspaceCache: typeof import("./workspaces/cache");

const summary = (id: string, fields: Partial<ThreadSummary> = {}) => ({ id, title: `Title ${id}`, updatedAt: "2026-11-20T10:00:00.000Z", messages: 2, ...fields }) as ThreadSummary;
const messages = (text: string): UIMessage[] => [{ id: text, role: "user", parts: [{ type: "text", text }] }];
const listAnswer = (list: ThreadSummary[], ok = true): ListAnswer => ({ ok, json: () => Promise.resolve({ threads: list }) });

/** The server's threads, by id: what GET /api/threads/:id answers, with its ETag. */
const server = new Map<string, { body: unknown; etag?: string; status?: number }>();
const fetchStub = vi.fn<typeof fetch>((input, init) => {
	const id = decodeURIComponent(String(input).split("/").at(-1) ?? "");
	const entry = server.get(id);
	if (!entry) return Promise.resolve(new Response("", { status: 404 }));
	const headers = (init?.headers ?? {}) as Record<string, string>;
	if (entry.etag && headers["If-None-Match"] === entry.etag) return Promise.resolve(new Response(null, { status: 304 }));
	return Promise.resolve(Response.json(entry.body, { status: entry.status ?? 200, headers: entry.etag ? { ETag: entry.etag } : {} }));
});

const flush = async () => {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
};
const params = () => new URL(location.href).searchParams;

beforeEach(async () => {
	vi.resetModules();
	vi.stubGlobal("indexedDB", undefined);
	vi.stubGlobal("fetch", fetchStub);
	localStorage.clear();
	server.clear();
	history.replaceState(null, "", "/");
	mocks.list.mockImplementation(() => Promise.resolve(listAnswer([])));
	threads = await import("./threads");
	cache = await import("./thread-cache");
	workspaceCache = await import("./workspaces/cache");
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	mocks.fromBoot.mockReturnValue(undefined);
});

describe("init", () => {
	it("starts a new thread with no thread in the URL, keeps the URL plain, and loads the list from the page", async () => {
		mocks.fromBoot.mockImplementation((key) => (key === "threads" ? [summary("a")] : undefined));
		const t = threads.useThreads();
		await t.init();
		expect(t.current.value).toMatch(/^[0-9a-f-]{8}$/);
		expect(params().has("t")).toBe(false);
		expect(mocks.openWorkspaceKey.value).toBe("");
		expect(t.messages.value).toEqual([]);
		expect(t.threads.value).toEqual([summary("a")]);
		expect(t.listLoaded.value).toBe(true);
		expect(JSON.parse(localStorage.getItem("ponder-chat:threads") ?? "[]")).toEqual([summary("a")]);
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("shows the list kept on this device first, dropping entries of another shape", async () => {
		localStorage.setItem(
			"ponder-chat:threads",
			JSON.stringify([summary("kept"), summary("bad", { messages: "2" as unknown as number }), { id: 1 }, summary("w", { workspaceId: "w1", scheduleId: "s1", unread: true })]),
		);
		let answer!: (value: ListAnswer) => void;
		mocks.list.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const t = threads.useThreads();
		const started = t.init();
		expect(t.threads.value.map((each) => each.id)).toEqual(["kept", "w"]);
		expect(t.listLoaded.value).toBe(true);
		answer(listAnswer([summary("server")]));
		await started;
		expect(t.threads.value.map((each) => each.id)).toEqual(["server"]);
	});

	it("survives a list on this device that is not JSON or not a list", async () => {
		localStorage.setItem("ponder-chat:threads", "{broken");
		const t = threads.useThreads();
		const started = t.init();
		expect(t.threads.value).toEqual([]);
		await started;
		localStorage.setItem("ponder-chat:threads", "{}");
		vi.resetModules();
		threads = await import("./threads");
		const again = threads.useThreads();
		const second = again.init();
		expect(again.threads.value).toEqual([]);
		expect(again.listLoaded.value).toBe(false);
		await second;
		expect(again.listLoaded.value).toBe(true);
	});

	it("opens the thread in the URL", async () => {
		history.replaceState(null, "", "/?t=abc");
		server.set("abc", { body: { messages: messages("hello"), running: true, workspaceId: "w1" }, etag: "v1" });
		const t = threads.useThreads();
		await t.init();
		expect(t.current.value).toBe("abc");
		expect(t.messages.value).toEqual(messages("hello"));
		expect(t.running.value).toBe(true);
		expect(t.currentWorkspace.value).toBe("w1");
		expect(cache.peekThread("abc")?.etag).toBe("v1");
	});

	it("comes back to the new thread after a reload", async () => {
		history.replaceState({ newThread: "n1" }, "", "/");
		const t = threads.useThreads();
		await t.init();
		expect(t.current.value).toBe("n1");
		expect(params().has("t")).toBe(false);
	});

	it("puts a new thread in the URL when its message went out after the person left it", async () => {
		history.replaceState({ newThread: "n1" }, "", "/");
		server.set("n1", { body: { messages: messages("sent late") }, etag: "v" });
		const t = threads.useThreads();
		await t.init();
		expect(t.messages.value).toEqual(messages("sent late"));
		expect(params().get("t")).toBe("n1");
	});

	it("opens no thread on a workspace page", async () => {
		history.replaceState(null, "", "/?w=handbook");
		const t = threads.useThreads();
		await t.init();
		expect(t.current.value).toBe("");
		expect(params().get("w")).toBe("handbook");
	});

	it("follows Back and Forward", async () => {
		server.set("b", { body: { messages: messages("b") }, etag: "v" });
		const t = threads.useThreads();
		await t.init();
		const first = t.current.value;

		history.pushState(null, "", "/?t=b");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await flush();
		expect(t.current.value).toBe("b");

		history.pushState(null, "", "/?w=space");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await flush();
		expect(t.current.value).toBe("b");

		history.pushState(null, "", "/?t=b");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await flush();
		expect(t.current.value).toBe("b");

		history.pushState(null, "", "/");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await flush();
		expect(t.current.value).not.toBe("b");
		expect(t.current.value).not.toBe(first);
	});
});

describe("refresh", () => {
	it("keeps the list when offline or refused", async () => {
		const t = threads.useThreads();
		t.threads.value = [summary("kept")];
		mocks.list.mockRejectedValueOnce(new Error("offline"));
		await t.refresh();
		expect(t.threads.value).toEqual([summary("kept")]);
		expect(t.listLoaded.value).toBe(true);
		mocks.list.mockResolvedValueOnce(listAnswer([], false));
		await t.refresh();
		expect(t.threads.value).toEqual([summary("kept")]);
	});

	it("marks the open chat read", async () => {
		const t = threads.useThreads();
		t.current.value = "u";
		mocks.list.mockResolvedValueOnce(listAnswer([summary("u", { unread: true }), summary("v", { unread: true })]));
		mocks.read.mockRejectedValueOnce(new Error("offline"));
		await t.refresh();
		await flush();
		expect(t.threads.value.map((each) => each.unread)).toEqual([undefined, true]);
		expect(mocks.read).toHaveBeenCalledWith({ param: { id: "u" } });
	});
});

describe("open", () => {
	it("shows the copy on this device at once, then a newer copy from the server", async () => {
		cache.writeThread("t1", { messages: messages("old"), running: false, etag: "v1" });
		server.set("t1", { body: { messages: messages("new"), failed: true }, etag: "v2" });
		const t = threads.useThreads();
		const opening = t.open("t1");
		expect(t.messages.value).toEqual(messages("old"));
		expect(t.loading.value).toBe(false);
		expect(params().get("t")).toBe("t1");
		await opening;
		expect(t.messages.value).toEqual(messages("new"));
		expect(t.failed.value).toBe(true);
		expect(t.revision.value).toBe(1);
		expect(fetchStub.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store", headers: { "If-None-Match": "v1" } });
	});

	it("keeps the copy when the server says it is the same", async () => {
		cache.writeThread("t1", { messages: messages("same"), running: false, etag: "v1" });
		server.set("t1", { body: { messages: messages("same") }, etag: "v1" });
		const t = threads.useThreads();
		await t.open("t1");
		expect(t.revision.value).toBe(0);
	});

	it("keeps the copy when the server's has the same messages under a new version", async () => {
		cache.writeThread("t1", { messages: messages("same"), running: false, etag: null });
		server.set("t1", { body: { messages: messages("same") }, etag: "v9" });
		const t = threads.useThreads();
		await t.open("t1");
		expect(t.revision.value).toBe(0);
	});

	it("keeps the chat's own messages while a reply is on its way", async () => {
		cache.writeThread("t1", { messages: messages("mine"), running: false, etag: "v1" });
		server.set("t1", { body: { messages: messages("theirs") }, etag: "v2" });
		const t = threads.useThreads();
		t.chatBusy.value = true;
		await t.open("t1");
		expect(t.messages.value).toEqual(messages("mine"));
		expect(t.revision.value).toBe(0);
	});

	it("shows an empty thread when the server has none, and keeps a copy on this device without the server", async () => {
		const t = threads.useThreads();
		const opening = t.open("new1");
		expect(t.loading.value).toBe(true);
		await opening;
		expect(t.loading.value).toBe(false);
		expect(t.messages.value).toEqual([]);

		cache.writeThread("t2", { messages: messages("kept"), running: false, etag: "v1" });
		fetchStub.mockRejectedValueOnce(new Error("offline"));
		await t.open("t2");
		expect(t.messages.value).toEqual(messages("kept"));
	});

	it("shows nothing for an answer that is not a thread, and does not keep an unsaved one", async () => {
		server.set("bad", { body: { messages: "x" }, etag: "v" });
		server.set("unsaved", { body: { messages: messages("draft") } });
		const t = threads.useThreads();
		await t.open("bad");
		expect(t.messages.value).toEqual([]);
		await t.open("unsaved");
		expect(t.messages.value).toEqual(messages("draft"));
		expect(cache.peekThread("unsaved")).toBeUndefined();
	});

	it("drops a slower answer for a thread no longer open", async () => {
		server.set("slow", { body: { messages: messages("slow") }, etag: "v" });
		server.set("fast", { body: { messages: messages("fast") }, etag: "v" });
		const t = threads.useThreads();
		const first = t.open("slow");
		const second = t.open("fast");
		await Promise.all([first, second]);
		expect(t.current.value).toBe("fast");
		expect(t.messages.value).toEqual(messages("fast"));
	});

	it("only fixes the URL for the thread already open", async () => {
		server.set("t1", { body: { messages: messages("a") }, etag: "v" });
		const t = threads.useThreads();
		await t.open("t1");
		fetchStub.mockClear();
		history.replaceState(null, "", "/?w=space");
		await t.open("t1");
		expect(params().get("t")).toBe("t1");
		expect(params().has("w")).toBe(false);
		await t.open("t1");
		expect(fetchStub).not.toHaveBeenCalled();
	});

	it("drops the copy from this device when another thread opened while it was read", async () => {
		const t = threads.useThreads();
		server.set("b", { body: { messages: messages("b") }, etag: "v" });
		const first = t.open("a");
		t.start();
		await first;
		expect(t.messages.value).toEqual([]);
		expect(t.current.value).not.toBe("a");
	});
});

describe("reload, resume, prefetch and remember", () => {
	it("reloads the open thread from the server", async () => {
		server.set("t1", { body: { messages: messages("server") }, etag: "v2" });
		const t = threads.useThreads();
		t.current.value = "t1";
		await t.reload("t1");
		expect(t.messages.value).toEqual(messages("server"));
		expect(t.revision.value).toBe(1);
		await t.reload("other");
		expect(t.revision.value).toBe(1);
	});

	it("resumes only a thread with a copy", async () => {
		const t = threads.useThreads();
		t.current.value = "none";
		t.resume();
		expect(fetchStub).not.toHaveBeenCalled();
		t.remember("none", { messages: messages("mine"), running: false });
		expect(cache.peekThread("none")?.etag).toBeNull();
		t.resume();
		await flush();
		expect(fetchStub).toHaveBeenCalled();
		expect(t.messages.value).toEqual(messages("mine"));
	});

	it("prefetches a thread once, and not the open or a kept one", async () => {
		server.set("p", { body: { messages: messages("p") }, etag: "v" });
		const t = threads.useThreads();
		t.current.value = "open";
		t.prefetch("open");
		t.prefetch("p");
		t.prefetch("p");
		await flush();
		expect(fetchStub).toHaveBeenCalledTimes(1);
		expect(cache.peekThread("p")?.messages).toEqual(messages("p"));
		t.prefetch("p");
		await flush();
		expect(fetchStub).toHaveBeenCalledTimes(1);
	});
});

describe("added", () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout"] }));

	it("puts a new thread at the top until the server names it", async () => {
		const t = threads.useThreads();
		t.added("n1", "Plan a trip\nwith details", "w1");
		expect(t.threads.value[0]).toMatchObject({ id: "n1", title: "Plan a trip", messages: 1, workspaceId: "w1" });
		t.added("n1", "again");
		expect(t.threads.value).toHaveLength(1);

		mocks.list.mockResolvedValueOnce(listAnswer([summary("n1", { title: "Plan a trip" })]));
		await vi.advanceTimersByTimeAsync(1_500);
		expect(t.threads.value.map((each) => each.id)).toEqual(["n1"]);
		mocks.list.mockResolvedValueOnce(listAnswer([summary("n1", { title: "Trip plan" })]));
		await vi.advanceTimersByTimeAsync(3_000);
		expect(t.threads.value[0]?.title).toBe("Trip plan");
		await vi.advanceTimersByTimeAsync(6_000);
		expect(mocks.list).toHaveBeenCalledTimes(2);
	});

	it("puts a new thread in the URL, in the same history entry, unless the person has left it", async () => {
		const t = threads.useThreads();
		t.start();
		const entries = history.length;
		t.added("other", "Hello");
		expect(params().has("t")).toBe(false);
		t.added(t.current.value, "Hello");
		expect(params().get("t")).toBe(t.current.value);
		expect(history.length).toBe(entries);
	});

	it("drops a new thread the server never lists", async () => {
		const t = threads.useThreads();
		t.added("gone", "Hello");
		expect(t.threads.value[0]).not.toHaveProperty("workspaceId");
		await vi.advanceTimersByTimeAsync(1_500 + 3_000 + 6_000);
		expect(mocks.list).toHaveBeenCalledTimes(3);
		expect(t.threads.value).toEqual([]);
	});

	it("stops asking once the thread was moved to the trash", async () => {
		const t = threads.useThreads();
		t.added("x", "Hello");
		await t.trash("x");
		expect(mocks.list).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_500);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(mocks.list).toHaveBeenCalledTimes(2);
		expect(t.threads.value).toEqual([]);
	});
});

describe("rename, trash and restore", () => {
	it("renames, then loads the list again", async () => {
		const t = threads.useThreads();
		await t.rename("a b", "New");
		expect(mocks.patch).toHaveBeenCalledWith({ param: { id: "a%20b" }, json: { title: "New" } });
		expect(mocks.list).toHaveBeenCalled();
	});

	it("moves a thread to the trash, opening the next one when it was open", async () => {
		server.set("next", { body: { messages: messages("next") }, etag: "v" });
		const t = threads.useThreads();
		await t.open("gone");
		cache.writeThread("gone", { messages: messages("x"), running: false, etag: "v" });
		mocks.list.mockResolvedValue(listAnswer([summary("next")]));
		await t.trash("gone");
		expect(mocks.trash).toHaveBeenCalledWith({ param: { id: "gone" } });
		expect(cache.peekThread("gone")).toBeUndefined();
		expect(t.current.value).toBe("next");
	});

	it("starts a new thread when the last one is moved to the trash", async () => {
		const t = threads.useThreads();
		await t.open("only");
		await t.trash("only");
		expect(t.current.value).not.toBe("only");
		expect(t.messages.value).toEqual([]);
	});

	it("leaves the open thread when another is moved to the trash", async () => {
		const t = threads.useThreads();
		await t.open("open");
		await t.trash("other");
		expect(t.current.value).toBe("open");
	});
});

describe("useWorkspaceThreads", () => {
	function listFor(byWorkspace: Record<string, ThreadSummary[]>) {
		mocks.list.mockImplementation(({ query }) => Promise.resolve(listAnswer(query.workspace ? (byWorkspace[query.workspace] ?? []) : [])));
	}

	it("lists a workspace's chats, newest first, with the person's own", async () => {
		listFor({ w1: [summary("old", { workspaceId: "w1", updatedAt: "2026-11-01T00:00:00Z" }), summary("elsewhere", { workspaceId: "w2" })] });
		const t = threads.useThreads();
		const id = ref("w1");
		const { chats, loaded } = threads.useWorkspaceThreads(() => id.value);
		expect(loaded.value).toBe(false);
		await flush();
		expect(loaded.value).toBe(true);
		expect(chats.value.map((chat) => chat.id)).toEqual(["old"]);

		t.listLoaded.value = true;
		t.threads.value = [summary("mine", { workspaceId: "w1", updatedAt: "2026-11-21T00:00:00Z" }), summary("notmine")];
		await flush();
		expect(chats.value.map((chat) => chat.id)).toEqual(["mine", "old"]);
		expect(workspaceCache.peekWorkspaceChats("w1")?.map((chat) => chat.id)).toEqual(["old", "elsewhere"]);
	});

	it("has no chats without a workspace", async () => {
		const id = ref("");
		const { chats, loaded } = threads.useWorkspaceThreads(() => id.value);
		await flush();
		expect(chats.value).toEqual([]);
		expect(loaded.value).toBe(false);
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("shows a workspace seen before at once, and asks again", async () => {
		workspaceCache.writeWorkspaceChats("w1", [summary("cached", { workspaceId: "w1" })]);
		listFor({ w1: [summary("fresh", { workspaceId: "w1" })] });
		const { chats, loaded } = threads.useWorkspaceThreads(() => "w1");
		expect(loaded.value).toBe(true);
		expect(chats.value.map((chat) => chat.id)).toEqual(["cached"]);
		await flush();
		expect(chats.value.map((chat) => chat.id)).toEqual(["fresh"]);
	});

	it("keeps what it has when the server refuses or is offline", async () => {
		mocks.list.mockResolvedValueOnce(listAnswer([], false));
		const { loaded, chats } = threads.useWorkspaceThreads(() => "w1");
		await flush();
		expect(loaded.value).toBe(true);
		expect(chats.value).toEqual([]);

		mocks.list.mockRejectedValueOnce(new Error("offline"));
		const other = threads.useWorkspaceThreads(() => "w2");
		await flush();
		expect(other.loaded.value).toBe(true);
	});

	it("tells a list that could not load from an empty one, through failed retries, until Try again loads it", async () => {
		mocks.list.mockResolvedValueOnce(listAnswer([], false));
		const { chats, failed, retry } = threads.useWorkspaceThreads(() => "w1");
		await flush();
		expect(failed.value).toBe(true);
		expect(chats.value).toEqual([]);

		mocks.list.mockRejectedValueOnce(new Error("offline"));
		await retry();
		expect(failed.value).toBe(true);

		listFor({ w1: [summary("back", { workspaceId: "w1" })] });
		await retry();
		expect(failed.value).toBe(false);
		expect(chats.value.map((chat) => chat.id)).toEqual(["back"]);
	});

	it("keeps a cached list, not a failure, when asking again fails", async () => {
		workspaceCache.writeWorkspaceChats("w1", [summary("cached", { workspaceId: "w1" })]);
		mocks.list.mockRejectedValueOnce(new Error("offline"));
		const { chats, failed } = threads.useWorkspaceThreads(() => "w1");
		await flush();
		expect(failed.value).toBe(false);
		expect(chats.value.map((chat) => chat.id)).toEqual(["cached"]);
	});

	it("drops a list asked for before a chat changed, and leaves out chats in the trash", async () => {
		let answer!: (value: ListAnswer) => void;
		mocks.list.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const t = threads.useThreads();
		const { chats } = threads.useWorkspaceThreads(() => "w1");
		await nextTick();
		listFor({ w1: [summary("keep", { workspaceId: "w1" }), summary("del", { workspaceId: "w1" })] });
		await t.trash("del");
		answer(listAnswer([summary("stale", { workspaceId: "w1" })]));
		await flush();
		expect(chats.value.map((chat) => chat.id)).toEqual(["keep"]);
	});

	it("shows a chat restored from the trash in its workspace's list again", async () => {
		const t = threads.useThreads();
		const { chats } = threads.useWorkspaceThreads(() => "w1");
		listFor({ w1: [summary("back", { workspaceId: "w1" })] });
		await t.trash("back");
		await flush();
		expect(chats.value).toEqual([]);
		await t.restore("back");
		await flush();
		expect(mocks.restore).toHaveBeenCalledWith({ param: { id: "back" } });
		expect(chats.value.map((chat) => chat.id)).toEqual(["back"]);
	});

	it("shares a request on its way, and prefetches a workspace not kept", async () => {
		threads.prefetchWorkspaceChats("w1");
		threads.prefetchWorkspaceChats("w1");
		await flush();
		expect(mocks.list).toHaveBeenCalledTimes(1);
		threads.prefetchWorkspaceChats("w1");
		await flush();
		expect(mocks.list).toHaveBeenCalledTimes(1);
	});
});

describe("currentThread", () => {
	it("finds the open thread in the list, and its workspace", () => {
		const t = threads.useThreads();
		t.threads.value = [summary("a", { workspaceId: "w" })];
		t.current.value = "a";
		expect(t.currentThread.value?.id).toBe("a");
		expect(t.currentWorkspace.value).toBe("w");
		t.current.value = "b";
		expect(t.currentWorkspace.value).toBeUndefined();
	});
});
