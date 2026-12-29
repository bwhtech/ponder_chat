import { ref } from "vue";
import { client, unwrap } from "./api";
import { isRecord } from "./json";

export type Suggestions = { messageId: string; suggestions: string[] };

export type SuggestionsClient = {
	load: (threadId: string) => Promise<Suggestions>;
	/** Each line of the answer: the suggestions finished so far, then the whole list. */
	ask: (threadId: string) => AsyncIterable<Suggestions>;
};

const apiClient: SuggestionsClient = {
	load: (threadId) => unwrap(client.api.threads[":id"].suggestions.$get({ param: { id: encodeURIComponent(threadId) } })),
	ask: async function* (threadId) {
		const response = await client.api.threads[":id"].suggestions.$post({ param: { id: encodeURIComponent(threadId) } });
		if (!response.ok || !response.body) return;
		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let rest = "";
		for (let read = await reader.read(); !read.done; read = await reader.read()) {
			const lines = (rest + read.value).split("\n");
			rest = lines.pop() ?? "";
			for (const line of lines) {
				if (!line) continue;
				const found: unknown = JSON.parse(line);
				// The server's own answer, as the typed client's are (server/reply-suggestions.ts).
				if (isRecord(found)) yield found as Suggestions;
			}
		}
	},
};

const MAX_CACHED_THREADS = 50;
const suggestionsCache = new Map<string, Suggestions>();
const inflightSuggestions = new Map<string, Promise<Suggestions | null>>();

function rememberSuggestions(threadId: string, found: Suggestions) {
	suggestionsCache.delete(threadId);
	suggestionsCache.set(threadId, found);
	if (suggestionsCache.size > MAX_CACHED_THREADS) {
		const oldest = suggestionsCache.keys().next().value;
		if (oldest !== undefined) suggestionsCache.delete(oldest);
	}
}

function loadCachedSuggestions(threadId: string): Promise<Suggestions | null> {
	const cached = suggestionsCache.get(threadId);
	if (cached) return Promise.resolve(cached);
	const pending = inflightSuggestions.get(threadId);
	if (pending) return pending;
	let request: Promise<Suggestions | null> | undefined = undefined;
	request = (async () => {
		try {
			const found = await apiClient.load(threadId);
			rememberSuggestions(threadId, found);
			return found;
		} catch {
			return null;
		} finally {
			if (request && inflightSuggestions.get(threadId) === request) inflightSuggestions.delete(threadId);
		}
	})();
	inflightSuggestions.set(threadId, request);
	return request;
}

/** Prefetches a thread's saved next-prompt suggestions in parallel with opening an uncached thread. */
export function prefetchReplySuggestions(threadId: string) {
	if (suggestionsCache.has(threadId) || inflightSuggestions.has(threadId)) return;
	try {
		void loadCachedSuggestions(threadId);
	} catch {
		// Safe when API client is partially mocked or unavailable.
	}
}

export function invalidateReplySuggestions(threadId: string) {
	suggestionsCache.delete(threadId);
}

export function clearReplySuggestionsCache() {
	suggestionsCache.clear();
	inflightSuggestions.clear();
}

/**
 * What to ask next under a chat's newest reply (server/reply-suggestions.ts): read with the chat,
 * and asked for once the page has watched a reply finish, shown together once all are written. An
 * answer for a reply that is no longer the newest is dropped, and a failure shows nothing: the chat
 * works the same without them.
 */
export function useReplySuggestions(threadId: string, newestId: () => string | undefined, transport: SuggestionsClient = apiClient) {
	const shown = ref<Suggestions | null>(null);
	const useCache = transport === apiClient;

	function take(found: Suggestions | null) {
		if (found?.suggestions.length && found.messageId === newestId()) shown.value = found;
	}

	async function ask() {
		if (useCache) invalidateReplySuggestions(threadId);
		let written: Suggestions | null = null;
		try {
			for await (const found of transport.ask(threadId)) written = found;
		} catch {
			// The chat works the same without them.
		}
		if (useCache && written) rememberSuggestions(threadId, written);
		take(written);
	}

	return {
		shown,
		load: async () => take(useCache ? await loadCachedSuggestions(threadId) : await transport.load(threadId).catch(() => null)),
		ask,
		clear: () => {
			if (useCache) invalidateReplySuggestions(threadId);
			shown.value = null;
		},
	};
}
