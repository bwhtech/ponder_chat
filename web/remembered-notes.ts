import { ref } from "vue";
import type { MemoryOperation, MemorySave } from "./memory";

export type Remembered = { save: MemorySave; operations: MemoryOperation[] };

export const MEMORY_LABELS = { add: "Remembered", update: "Updated memory", forget: "Forgot" } as const;

const MAX_CACHED_THREADS = 50;
const savesCache = new Map<string, MemorySave[]>();
const inflightSaves = new Map<string, Promise<MemorySave[]>>();

function rememberSaves(threadId: string, saves: MemorySave[]) {
	savesCache.delete(threadId);
	savesCache.set(threadId, saves);
	if (savesCache.size > MAX_CACHED_THREADS) {
		const oldest = savesCache.keys().next().value;
		if (oldest !== undefined) savesCache.delete(oldest);
	}
}

function readThreadSaves(threadId: string, wait: boolean): Promise<MemorySave[]> {
	if (!wait) {
		const cached = savesCache.get(threadId);
		if (cached) return Promise.resolve(cached);
		const pending = inflightSaves.get(threadId);
		if (pending) return pending;
	} else {
		savesCache.delete(threadId);
	}
	let request: Promise<MemorySave[]> | undefined = undefined;
	request = (async () => {
		try {
			const { fetchThreadSaves } = await import("./memory");
			const saves = await fetchThreadSaves(threadId, { wait });
			rememberSaves(threadId, saves);
			return saves;
		} finally {
			if (!wait && request && inflightSaves.get(threadId) === request) inflightSaves.delete(threadId);
		}
	})();
	if (!wait) inflightSaves.set(threadId, request);
	return request;
}

/** Prefetches a thread's memory decisions in parallel with opening an uncached thread. */
export function prefetchRememberedNotes(threadId: string) {
	if (savesCache.has(threadId) || inflightSaves.has(threadId)) return;
	void readThreadSaves(threadId, false).catch(() => undefined);
}

export function invalidateRememberedNotes(threadId: string) {
	savesCache.delete(threadId);
}

export function clearRememberedNotesCache() {
	savesCache.clear();
	inflightSaves.clear();
}

/**
 * The notes under a chat's replies: what each reply added to memory, by message id, one
 * entry per save so each can be undone. Memory saves after the reply, so the chat loads
 * again with `wait` once a reply finishes, and the server waits for the save.
 */
export function useRememberedNotes(threadId: string) {
	const byMessage = ref(new Map<string, Remembered[]>());
	/** Saves that arrived after the first load (a reply just finished): only these animate in. */
	const fresh = ref(new Set<number>());
	const shown = new Set<number>();
	let loaded = false;

	// The calls to the server (memory.ts) load with the first: a new chat makes none.
	async function load({ wait = false } = {}) {
		const notes = notesByMessage(await readThreadSaves(threadId, wait));
		const ids = [...notes.values()].flat().map(({ save }) => save.id);
		fresh.value = new Set(loaded ? ids.filter((id) => !shown.has(id)) : []);
		for (const id of ids) shown.add(id);
		loaded = true;
		byMessage.value = notes;
	}

	async function undo(save: MemorySave) {
		try {
			await (await import("./memory")).undoSave(save.id);
		} finally {
			invalidateRememberedNotes(threadId);
			await load();
		}
	}

	return { byMessage, fresh, load, undo };
}

/** Whether a save changed anything that can still be undone. */
export function canUndo(save: MemorySave) {
	return !save.undoneAt && !save.undoOf && save.operations.some((op) => op.status === "applied");
}

/** The saves that changed something, by the message they came from, oldest first. */
function notesByMessage(saves: MemorySave[]) {
	const notes = new Map<string, Remembered[]>();
	for (const save of [...saves].reverse()) {
		if (!save.messageId) continue;
		const operations = save.operations.filter((op) => op.status === "applied");
		if (operations.length) notes.set(save.messageId, [...(notes.get(save.messageId) ?? []), { save, operations }]);
	}
	return notes;
}
