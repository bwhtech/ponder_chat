import { CancelledError } from "@tanstack/vue-query";
import { ref } from "vue";
import type { MemoryOperation, MemorySave } from "./memory";
import { queryClient } from "./query-client";

export type Remembered = { save: MemorySave; operations: MemoryOperation[] };

export const MEMORY_LABELS = { add: "Remembered", update: "Updated memory", forget: "Forgot" } as const;

/** Counts the clears, so a read that started before one does not fill the cache again. */
let cacheGeneration = 0;

const savesKey = (threadId: string) => ["thread-saves", threadId] as const;

async function fetchSaves(threadId: string, wait: boolean): Promise<MemorySave[]> {
	const { fetchThreadSaves } = await import("./memory");
	return fetchThreadSaves(threadId, { wait });
}

async function readThreadSaves(threadId: string): Promise<MemorySave[]> {
	const generation = cacheGeneration;
	try {
		return await queryClient.fetchQuery({ queryKey: savesKey(threadId), queryFn: () => fetchSaves(threadId, false) });
	} catch (error) {
		// Dropped for a newer answer while it ran (invalidateRememberedNotes): read that one.
		if (error instanceof CancelledError && generation === cacheGeneration) return readThreadSaves(threadId);
		throw error;
	}
}

/**
 * Reads the saves once the server has finished the one still running. Not a `fetchQuery`: that
 * would join a prefetch already on its way, which does not wait, and the chat's `remember`
 * (threads.ts), which runs as the reply ends, would cancel it.
 */
async function awaitThreadSaves(threadId: string): Promise<MemorySave[]> {
	const generation = cacheGeneration;
	void queryClient.invalidateQueries({ queryKey: savesKey(threadId), exact: true, refetchType: "none" });
	const saves = await fetchSaves(threadId, true);
	if (generation === cacheGeneration) {
		// A read still on its way is older than this answer, and must not replace it.
		invalidateRememberedNotes(threadId);
		queryClient.setQueryData(savesKey(threadId), saves);
	}
	return saves;
}

/** Prefetches a thread's memory decisions in parallel with opening an uncached thread. */
export function prefetchRememberedNotes(threadId: string) {
	void queryClient.prefetchQuery({ queryKey: savesKey(threadId), queryFn: () => fetchSaves(threadId, false) });
}

/**
 * Removes the saves rather than marking them stale: a read on its way would still land as
 * fresh, and the next one would join it, so an undone save would come back.
 */
export function invalidateRememberedNotes(threadId: string) {
	queryClient.removeQueries({ queryKey: savesKey(threadId), exact: true });
}

export function clearRememberedNotesCache() {
	cacheGeneration++;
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
		const notes = notesByMessage(await (wait ? awaitThreadSaves(threadId) : readThreadSaves(threadId)));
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
