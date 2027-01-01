import { ref } from "vue";
import { client, unwrap } from "./api";
import { isRecord } from "./json";
import { queryClient } from "./query-client";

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
				if (line === "") continue;
				const found: unknown = JSON.parse(line);
				// The server's own answer, as the typed client's are (server/reply-suggestions.ts).
				if (isRecord(found)) yield found as Suggestions;
			}
		}
	},
};

const suggestionsKey = (threadId: string) => ["thread-suggestions", threadId] as const;

function loadCachedSuggestions(threadId: string): Promise<Suggestions | null> {
	return queryClient.fetchQuery({ queryKey: suggestionsKey(threadId), queryFn: () => apiClient.load(threadId) }).catch(() => null);
}

/** Prefetches a thread's saved next-prompt suggestions in parallel with opening an uncached thread. */
export function prefetchReplySuggestions(threadId: string) {
	void queryClient.prefetchQuery({ queryKey: suggestionsKey(threadId), queryFn: () => apiClient.load(threadId) });
}

/** Cancels a load on its way too: its suggestions are for an older reply, and `loadCachedSuggestions` takes that as none. */
export function invalidateReplySuggestions(threadId: string) {
	queryClient.removeQueries({ queryKey: suggestionsKey(threadId), exact: true });
}

export function clearReplySuggestionsCache() {
	queryClient.removeQueries({ queryKey: ["thread-suggestions"] });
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
		if (found && found.suggestions.length > 0 && found.messageId === newestId()) shown.value = found;
	}

	async function ask() {
		if (useCache) invalidateReplySuggestions(threadId);
		let written: Suggestions | null = null;
		try {
			for await (const found of transport.ask(threadId)) written = found;
		} catch {
			// The chat works the same without them.
		}
		if (useCache && written) queryClient.setQueryData(suggestionsKey(threadId), written);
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
