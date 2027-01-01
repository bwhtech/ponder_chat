import { ref } from "vue";
import type { MemoryOperation, MemorySave } from "./memory";
import { queryClient } from "./query-client";

export type Remembered = { save: MemorySave; operations: MemoryOperation[] };

export const MEMORY_LABELS = { add: "Remembered", update: "Updated memory", forget: "Forgot" } as const;

const savesKey = (threadId: string) => ["thread-saves", threadId] as const;

async function fetchSaves(threadId: string, wait: boolean): Promise<MemorySave[]> {
	const { fetchThreadSaves } = await import("./memory");
	return fetchThreadSaves(threadId, { wait });
}

function readThreadSaves(threadId: string, wait: boolean): Promise<MemorySave[]> {
	return queryClient.fetchQuery({
		queryKey: savesKey(threadId),
		queryFn: () => fetchSaves(threadId, wait),
		...(wait ? { staleTime: 0 } : {}),
	});
}

/** Prefetches a thread's memory decisions in parallel with opening an uncached thread. */
export function prefetchRememberedNotes(threadId: string) {
	void queryClient.prefetchQuery({ queryKey: savesKey(threadId), queryFn: () => fetchSaves(threadId, false) });
}

export function invalidateRememberedNotes(threadId: string) {
	queryClient.removeQueries({ queryKey: savesKey(threadId), exact: true });
}

export function clearRememberedNotesCache() {
	queryClient.removeQueries({ queryKey: ["thread-saves"] });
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
	return save.undoneAt === null && save.undoOf === null && save.operations.some((op) => op.status === "applied");
}

/** The saves that changed something, by the message they came from, oldest first. */
function notesByMessage(saves: MemorySave[]) {
	const notes = new Map<string, Remembered[]>();
	for (const save of [...saves].reverse()) {
		if (save.messageId === null || save.messageId === "") continue;
		const operations = save.operations.filter((op) => op.status === "applied");
		if (operations.length > 0) notes.set(save.messageId, [...(notes.get(save.messageId) ?? []), { save, operations }]);
	}
	return notes;
}
