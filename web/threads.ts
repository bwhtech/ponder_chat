import type { UIMessage } from "ai";
import { computed, ref, shallowRef, watch } from "vue";
import { nameFromFirstMessage } from "../shared/thread-name";
import { client, unwrap, type Answer } from "./api";
import { fromBoot } from "./boot";
import { isRecord } from "./json";
import { newThreadInHistory } from "./new-thread";
import { invalidateRememberedNotes, prefetchRememberedNotes } from "./remembered-notes";
import { prefetchReplyFeedback } from "./reply-feedback";
import { invalidateReplySuggestions, prefetchReplySuggestions } from "./reply-suggestions";
import { forgetThread, peekThread, readThread, threadFrom, writeThread, type CachedThread } from "./thread-cache";
import { forgetChat, peekWorkspaceChats, writeWorkspaceChats } from "./workspaces/cache";
import { openDashboardKey, openWorkspaceKey } from "./workspaces/store";

/**
 * The person's threads and the one open now. The open thread lives in the URL
 * (`?t=<id>`), so a link, a reload and Back / Forward all land on it. Switching
 * loads the thread's messages without reloading the page. A new thread has a plain URL
 * until its first message goes out: its id waits in the history entry's state, so a reload
 * and Back / Forward still land on it, and on its draft.
 *
 * A thread kept on this device (thread-cache.ts) shows at once, and the server is
 * asked afterwards: a 304 when nothing changed, or the newer thread, which replaces
 * the chat unless a reply is on its way. The list is kept in localStorage the same way.
 *
 * A workspace page (`?w=<slug>`) takes the open thread's place in the URL; opening a thread
 * takes it back.
 */
export type ThreadSummary = Answer<typeof client.api.threads.$get>["threads"][number];

const LIST_KEY = "ponder-chat:threads";
const threads = ref<ThreadSummary[]>([]);
/** The list came from the server, or from this device: until then the sidebar shows skeleton rows. */
const listLoaded = ref(false);
/** The first load could not reach the server and this device had no cached list to keep. */
const listFailed = ref(false);
/** A manual retry after an initial load failure is in flight (keeps the button mounted & pending). */
const listRetrying = ref(false);
const current = ref("");
const messages = shallowRef<UIMessage[]>([]);
/** Fetching a thread this device does not have: the chat shows a skeleton. */
const loading = ref(false);
/** The open thread had a reply still being written when it was loaded; the chat reconnects to it. */
const running = ref(false);
/** The open thread's last reply failed (the model kept erroring); the chat offers Retry. */
const failed = ref(false);
/** The open thread's workspace, from the server's copy; null for a thread in no workspace, or a new one. */
const threadWorkspace = ref<string | null>(null);
/** Goes up when a newer copy of the open thread replaces the one shown, so the chat remounts with it. */
const revision = ref(0);
/**
 * The open chat is sending or receiving. A newer copy from the server is then dropped rather
 * than cut the reply off: when the reply ends, the chat's own messages are the newest, and it
 * saves them (remember) without an etag, so the next open fetches the thread whole.
 */
const chatBusy = ref(false);
// Each open() takes a number; a slower answer for a thread no longer open is dropped.
let opening = 0;
const inflight = new Map<string, Promise<CachedThread | "same" | undefined>>();
/** Threads started on this page that the server's list may not have yet. */
const pending = new Map<string, ThreadSummary>();

export function useThreads() {
	const currentThread = computed(() => threads.value.find((thread) => thread.id === current.value));
	/** The open chat's workspace: from the list, or from the thread itself when the list does not have it yet. */
	const currentWorkspace = computed(() => currentThread.value?.workspaceId ?? threadWorkspace.value ?? undefined);
	return {
		threads,
		listLoaded,
		listFailed,
		listRetrying,
		current,
		currentThread,
		currentWorkspace,
		messages,
		running,
		failed,
		loading,
		revision,
		chatBusy,
		reload,
		refresh,
		open,
		resume,
		prefetch,
		remember,
		start,
		added,
		rename,
		trash,
		restore,
		init,
	};
}

/** Opens the thread in the URL, or a new one, and keeps it in step with Back / Forward. */
async function init() {
	// Read now, not on load: signing in (account.ts) may have just cleared another person's list.
	threads.value = storedList();
	listLoaded.value = threads.value.length > 0;
	await Promise.all([refresh(), openFromHistory()]);
	addEventListener("popstate", () => void openFromHistory());
}

/** Opens the thread of the history entry the page is on: the one in its URL, its new one, or else a new one. */
async function openFromHistory() {
	const params = new URL(location.href).searchParams;
	const id = params.get("t");
	if (id) return open(id, { push: false });
	// A workspace page has no thread open until one is picked or started.
	if (params.has("w")) return;
	const started = newThreadInHistory();
	if (!started) return start({ push: false });
	if (started !== current.value) await load(started);
	// Its first message went out after the person left this entry, as when its files were still uploading.
	if (started === newThreadInHistory() && (messages.value.length || threads.value.some((thread) => thread.id === started))) setUrl(started, false);
}

async function refresh() {
	const wasFailed = listFailed.value && !listLoaded.value;
	if (wasFailed) {
		if (listRetrying.value) return;
		listRetrying.value = true;
	} else {
		listFailed.value = false;
	}
	try {
		const fresh: ThreadSummary[] | undefined = fromBoot("threads") ?? (await fetchList());
		if (!fresh) {
			if (threads.value.length) listLoaded.value = true;
			else listFailed.value = true;
			return;
		}
		for (const id of pending.keys()) if (fresh.some((thread) => thread.id === id)) pending.delete(id);
		threads.value = [...pending.values(), ...fresh];
		listLoaded.value = true;
		listFailed.value = false;
		try {
			localStorage.setItem(LIST_KEY, JSON.stringify(fresh));
		} catch {
			// Private windows or full storage: keep the loaded list in memory.
		}
		// The open chat is read, even when its run ended after it opened.
		markRead(current.value);
	} catch {
		// Offline: keep the list this device has, or flag the failure when there is none.
		if (threads.value.length) listLoaded.value = true;
		else listFailed.value = true;
	} finally {
		listRetrying.value = false;
	}
}

/** The list from the server; undefined when it refused. The first one comes with the page (boot.ts). */
async function fetchList(): Promise<ThreadSummary[] | undefined> {
	const response = await client.api.threads.$get({ query: {} });
	return response.ok ? (await response.json()).threads : undefined;
}

/**
 * The person's chats in one workspace, newest first: the server's list for the workspace,
 * which it filters before its limit of 200, so a workspace's older chats are there however
 * many newer chats are elsewhere. With the chats of the person's list in that workspace,
 * which has a chat started on this page and its new title first. Asked again whenever the
 * person's list changes (a refresh, a rename, a delete), so the two never disagree for long.
 */
export function useWorkspaceThreads(workspaceId: () => string) {
	const fetched = ref<ThreadSummary[]>([]);
	/** The workspace whose list has been asked for once, answered or not: until then, no chats does not mean none. */
	const askedFor = ref("");
	/** The last ask failed and there was no list to keep: no chats then means "could not load", not "none". */
	const loadFailed = ref(false);
	/** The workspace whose list did come, from the server or this page's cache: a failure then keeps it. */
	let listFor = "";
	// Each ask takes a number; a slower answer for another workspace, or an older one, is dropped.
	let asking = 0;
	async function ask() {
		const id = workspaceId();
		const token = ++asking;
		if (!id) return void (fetched.value = []);
		// A workspace opened before on this page (workspaces/cache.ts): its list shows at once, and is asked again.
		const cached = askedFor.value === id ? undefined : peekWorkspaceChats(id);
		if (cached) {
			fetched.value = cached;
			askedFor.value = id;
			listFor = id;
		}
		const fresh = await fetchWorkspaceChats(id);
		// Asked for before a chat changed: the ask that change started has the newer list.
		if (token !== asking || fresh === "older") return;
		if (fresh) {
			fetched.value = fresh;
			listFor = id;
		}
		loadFailed.value = !fresh && listFor !== id;
		askedFor.value = id;
	}
	// Only re-ask when this workspace's own threads change in the sidebar list, not on unrelated chats.
	const workspaceThreadsKey = computed(() => {
		const id = workspaceId();
		if (!id) return "";
		return threads.value
			.filter((thread) => thread.workspaceId === id)
			.map((thread) => `${thread.id}:${thread.updatedAt}:${thread.title}`)
			.join("|");
	});
	watch([workspaceId, workspaceThreadsKey, chatsChanged], ask, { immediate: true });
	const chats = computed(() => {
		const id = workspaceId();
		if (!id) return [];
		const byId = new Map(fetched.value.filter((thread) => thread.workspaceId === id && !deleted.value.has(thread.id)).map((thread) => [thread.id, thread]));
		if (listLoaded.value) for (const thread of threads.value) if (thread.workspaceId === id) byId.set(thread.id, thread);
		return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	});
	const loaded = computed(() => Boolean(workspaceId()) && askedFor.value === workspaceId());
	return { chats, loaded, failed: computed(() => loadFailed.value && chats.value.length === 0), retry: ask };
}

/**
 * Goes up each time this page trashes, restores, renames or starts a chat. A workspace's list asked for
 * before then may not have the change: it is neither shared with a later ask nor kept, and
 * the change asks again (useWorkspaceThreads). A chat moved to the trash leaves every list at once.
 */
const chatsChanged = ref(0);
const deleted = shallowRef<ReadonlySet<string>>(new Set());
function chatChanged() {
	chatsChanged.value++;
}

type WorkspaceChats = ThreadSummary[] | undefined | "older";
const chatsInflight = new Map<string, { version: number; request: Promise<WorkspaceChats> }>();

/**
 * The server's list of the person's chats in a workspace, kept for the next visit
 * (workspaces/cache.ts); undefined when it could not be reached (offline: the person's list
 * still gives the chats it has), and "older" when a chat changed while it was on its way. A
 * request on its way for the workspace, asked for since the last change, is shared.
 */
function fetchWorkspaceChats(id: string) {
	const version = chatsChanged.value;
	const pending = chatsInflight.get(id);
	if (pending?.version === version) return pending.request;
	const request = (async (): Promise<WorkspaceChats> => {
		try {
			const response = await client.api.threads.$get({ query: { workspace: id } });
			if (!response.ok) return undefined;
			const list = (await response.json()).threads;
			if (version !== chatsChanged.value) return "older";
			writeWorkspaceChats(id, list);
			return list;
		} catch {
			return undefined;
		} finally {
			if (chatsInflight.get(id)?.version === version) chatsInflight.delete(id);
		}
	})();
	chatsInflight.set(id, { version, request });
	return request;
}

/** Fetches a workspace's chats ahead of a click on its row, as `prefetch` does a chat's messages. */
export function prefetchWorkspaceChats(id: string) {
	if (!peekWorkspaceChats(id)) void fetchWorkspaceChats(id);
}

async function open(id: string, { push = true } = {}) {
	// Open already, behind a workspace page: only the URL goes back to it. Its chat
	// mounts again, and the shell calls resume() for that.
	if (id === current.value) return void (new URL(location.href).searchParams.get("t") !== id && setUrl(id, push));
	const loaded = load(id);
	setUrl(id, push);
	await loaded;
}

/**
 * The open thread's chat mounts again, back from a workspace page (Shell.vue).
 * `messages` still holds the thread as it opened; the chat's own messages since then are in
 * the cache (remember), so it shows those, and asks the server. A new thread that has
 * sent nothing has no copy, and nothing to restore.
 */
function resume() {
	if (peekThread(current.value)) void load(current.value);
}

/** Shows the thread from this device at once, then asks the server for a newer copy. */
async function load(id: string) {
	const token = ++opening;
	// The messages change with the id, so the chat never mounts the new thread with the old one's messages.
	const peeked = peekThread(id);
	if (peeked) show(peeked);
	else loading.value = true;
	current.value = id;
	markRead(id);

	const cached = peeked ?? (await readThread(id));
	if (token !== opening) return;
	if (cached && !peeked) show(cached);

	// On an uncached open, fetch auxiliary thread data in parallel with GET /api/threads/:id
	// instead of waiting for ChatView to mount after the thread arrives.
	if (!cached) {
		prefetchRememberedNotes(id);
		prefetchReplyFeedback(id);
		prefetchReplySuggestions(id);
	}

	const fresh = await fetchThread(id, cached?.etag ?? null);
	if (token !== opening) return;
	loading.value = false;
	if (fresh && fresh !== "same") threadWorkspace.value = fresh.workspaceId ?? null;
	if (!cached) return show(fresh && fresh !== "same" ? fresh : { messages: [], running: false, etag: null });
	// Nothing new, or the same messages under a new version (the page saved them itself).
	if (!fresh || fresh === "same" || sameThread(cached, fresh)) return;
	// A reply is on its way: the chat's own messages will be newer than this copy (chatBusy).
	if (chatBusy.value) return;
	show(fresh);
	revision.value++;
}

/**
 * The open thread as the server saved it, in place of the page's copy: an answer from
 * another tab, or an earlier reply, went ahead of this page (ChatView.vue).
 */
async function reload(id: string) {
	invalidateRememberedNotes(id);
	invalidateReplySuggestions(id);
	const fresh = await fetchThread(id, null);
	if (!fresh || fresh === "same" || id !== current.value) return;
	show(fresh);
	revision.value++;
}

/**
 * A saved chat's messages for a chat that opens beside a Dashboard (DashboardChatDrawer.vue),
 * not as the open thread: the server's copy, or this device's when the server can't be reached.
 * Undefined when neither has it.
 */
export async function threadForDrawer(id: string): Promise<CachedThread | undefined> {
	const cached = peekThread(id) ?? (await readThread(id));
	const fresh = await fetchThread(id, cached?.etag ?? null);
	return fresh && fresh !== "same" ? fresh : cached;
}

/** Fetches a thread into the cache ahead of a click: on hover, focus or touch in the list. */
function prefetch(id: string) {
	if (id === current.value || peekThread(id) || inflight.has(id)) return;
	void readThread(id).then((cached) => cached || fetchThread(id, null));
}

/** The chat's own messages after a reply, so coming back to the thread is instant. */
function remember(id: string, thread: Omit<CachedThread, "etag">) {
	invalidateRememberedNotes(id);
	invalidateReplySuggestions(id);
	writeThread(id, { ...thread, etag: null });
}

/** The server's copy, "same" when it matches `etag` (a 304), or undefined when it could not be reached. */
function fetchThread(id: string, etag: string | null) {
	const pending = inflight.get(id);
	if (pending) return pending;
	const request = (async () => {
		try {
			const response = await fetch(`/api/threads/${encodeURIComponent(id)}`, {
				// The cache here does the revalidating; the browser's would only add a second copy.
				cache: "no-store",
				headers: etag ? { "If-None-Match": etag } : {},
			});
			if (response.status === 304) return "same" as const;
			if (!response.ok) return undefined;
			const thread = threadFrom(await response.json(), response.headers.get("ETag"));
			if (!thread) return undefined;
			// Not saved yet (a new thread in the URL): nothing to keep.
			if (thread.etag) writeThread(id, thread);
			return thread;
		} catch {
			return undefined;
		} finally {
			inflight.delete(id);
		}
	})();
	inflight.set(id, request);
	return request;
}

function show(thread: CachedThread) {
	loading.value = false;
	threadWorkspace.value = thread.workspaceId ?? null;
	messages.value = thread.messages;
	running.value = thread.running;
	failed.value = !!thread.failed;
}

function sameThread(a: CachedThread, b: CachedThread) {
	if (a.running !== b.running || !!a.failed !== !!b.failed) return false;
	if (a.messages === b.messages) return true;
	if (a.messages.length !== b.messages.length) return false;
	for (let index = 0; index < a.messages.length; index++) {
		const left = a.messages[index]!;
		const right = b.messages[index]!;
		if (left.id !== right.id || left.role !== right.role || left.parts.length !== right.parts.length) return false;
	}
	return JSON.stringify(a.messages) === JSON.stringify(b.messages);
}

/** A new, empty thread. It joins the list when its first message goes out (added). */
function start({ push = true } = {}) {
	opening++;
	const id = crypto.randomUUID().slice(0, 8);
	messages.value = [];
	running.value = false;
	failed.value = false;
	loading.value = false;
	threadWorkspace.value = null;
	current.value = id;
	setUrl(id, push, { sent: false });
}

/**
 * A new thread's first message went out: its id goes in the URL, unless the person has left it,
 * and the thread joins the top of the list now, named by that message, as the server names it
 * until it has a title. The server names it with a cheap model a moment later
 * (server/thread-title.ts), so the list is asked again until the name changes.
 */
function added(id: string, text: string, workspaceId?: string) {
	if (newThreadInHistory() === id) setUrl(id, false);
	if (threads.value.some((thread) => thread.id === id)) return;
	const thread = { id, title: nameFromFirstMessage(text), updatedAt: new Date().toISOString(), messages: 1, ...(workspaceId && { workspaceId }) };
	pending.set(id, thread);
	threads.value = [thread, ...threads.value];
	chatChanged();
	void waitForTitle(id, thread.title);
}

async function waitForTitle(id: string, untitled: string) {
	for (const wait of [1_500, 3_000, 6_000]) {
		await new Promise((resolve) => setTimeout(resolve, wait));
		await refresh();
		const thread = threads.value.find((each) => each.id === id);
		if (!thread || thread.title !== untitled) return;
	}
	// Still not on the server (the message was refused, say): it leaves the list.
	if (pending.delete(id)) threads.value = threads.value.filter((thread) => thread.id !== id);
}

async function rename(id: string, title: string) {
	await unwrap(client.api.threads[":id"].$patch({ param: { id: encodeURIComponent(id) }, json: { title } }), "The chat could not be renamed.");
	chatChanged();
	await refresh();
}

/** Moves the chat to the trash (Settings → Trash), where it stays for 30 days. */
async function trash(id: string) {
	await unwrap(client.api.threads[":id"].$delete({ param: { id: encodeURIComponent(id) } }), "The chat could not be moved to the trash.");
	forgetThread(id);
	forgetChat(id);
	deleted.value = new Set([...deleted.value, id]);
	chatChanged();
	pending.delete(id);
	await refresh();
	if (id === current.value) {
		const next = threads.value[0];
		if (next) await open(next.id);
		else start();
	}
}

/** Brings the chat back from the trash, to its place in the lists. */
async function restore(id: string) {
	await unwrap(client.api.threads[":id"].restore.$post({ param: { id: encodeURIComponent(id) } }), "The chat could not be restored.");
	deleted.value = new Set([...deleted.value].filter((each) => each !== id));
	chatChanged();
	await refresh();
}

/**
 * A schedule's chat is unread until it is opened: the dot goes at once, and the server is
 * told (POST, as GET /api/threads/:id may answer from its cache). Offline, the next list
 * brings the dot back, and the next open clears it.
 */
function markRead(id: string) {
	if (!threads.value.some((thread) => thread.id === id && thread.unread)) return;
	threads.value = threads.value.map((thread) => (thread.id === id ? { ...thread, unread: undefined } : thread));
	try {
		localStorage.setItem(LIST_KEY, JSON.stringify(threads.value.filter((thread) => !pending.has(thread.id))));
	} catch {
		// Private windows or full storage: keep the read state in memory.
	}
	void client.api.threads[":id"].read.$post({ param: { id: encodeURIComponent(id) } }).catch(() => undefined);
}

function storedList(): ThreadSummary[] {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(LIST_KEY) ?? "[]");
		return Array.isArray(stored) ? stored.filter(isThreadSummary) : [];
	} catch {
		return [];
	}
}

function isThreadSummary(value: unknown): value is ThreadSummary {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		typeof value.title === "string" &&
		typeof value.updatedAt === "string" &&
		typeof value.messages === "number" &&
		(value.workspaceId === undefined || typeof value.workspaceId === "string") &&
		(value.scheduleId === undefined || typeof value.scheduleId === "string") &&
		(value.unread === undefined || value.unread === true)
	);
}

/** Puts the thread in the URL, or only in the history entry's state while nothing is sent in it. */
function setUrl(id: string, push: boolean, { sent = true } = {}) {
	const url = new URL(location.href);
	url.searchParams.delete("w");
	url.searchParams.delete("d");
	openWorkspaceKey.value = "";
	openDashboardKey.value = "";
	if (sent) url.searchParams.set("t", id);
	else url.searchParams.delete("t");
	const state = sent ? null : { newThread: id };
	if (push) history.pushState(state, "", url);
	else history.replaceState(state, "", url);
}
