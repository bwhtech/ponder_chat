import { ref } from "vue";
import { client, unwrap } from "./api";

export type Suggestions = { messageId: string; suggestions: string[] };

export type SuggestionsClient = {
	load: (threadId: string) => Promise<Suggestions>;
	ask: (threadId: string) => Promise<Suggestions>;
};

const apiClient: SuggestionsClient = {
	load: (threadId) => unwrap(client.api.threads[":id"].suggestions.$get({ param: { id: encodeURIComponent(threadId) } })),
	ask: (threadId) => unwrap(client.api.threads[":id"].suggestions.$post({ param: { id: encodeURIComponent(threadId) } })),
};

/**
 * What to ask next under a chat's newest reply (server/reply-suggestions.ts): read with the chat,
 * and asked for once the page has watched a reply finish. An answer for a reply that is no longer
 * the newest is dropped, and a failure shows nothing: the chat works the same without them.
 */
export function useReplySuggestions(threadId: string, newestId: () => string | undefined, transport: SuggestionsClient = apiClient) {
	const shown = ref<Suggestions | null>(null);

	async function take(answer: Promise<Suggestions>) {
		const found = await answer.catch(() => null);
		if (found?.suggestions.length && found.messageId === newestId()) shown.value = found;
	}

	return {
		shown,
		load: () => take(transport.load(threadId)),
		ask: () => take(transport.ask(threadId)),
		clear: () => (shown.value = null),
	};
}
