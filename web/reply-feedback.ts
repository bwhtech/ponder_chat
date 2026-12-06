import { ref } from "vue";
import { client, unwrap } from "./api";
import { toast } from "./toasts";

export type Rating = "up" | "down";

export type FeedbackClient = {
	load: (threadId: string) => Promise<Record<string, Rating>>;
	vote: (threadId: string, messageId: string, rating: Rating) => Promise<void>;
	clear: (threadId: string, messageId: string) => Promise<void>;
};

const apiClient: FeedbackClient = {
	async load(threadId) {
		const { feedback } = await unwrap(client.api.threads[":id"].feedback.$get({ param: { id: encodeURIComponent(threadId) } }));
		return feedback;
	},
	async vote(threadId, messageId, rating) {
		await unwrap(
			client.api.threads[":id"].feedback[":messageId"].$put({
				param: { id: encodeURIComponent(threadId), messageId: encodeURIComponent(messageId) },
				json: { rating },
			}),
		);
	},
	async clear(threadId, messageId) {
		await unwrap(
			client.api.threads[":id"].feedback[":messageId"].$delete({
				param: { id: encodeURIComponent(threadId), messageId: encodeURIComponent(messageId) },
			}),
		);
	},
};

/**
 * Thumbs up / down votes for one chat, keyed by reply message id.
 * Loaded separately from GET /api/threads/:id so voting never changes the thread's ETag
 * cache on the person's device. Clicking a thumb updates the UI on the same frame and
 * rolls back quietly if the save fails; rapid clicks are sequenced per message so an
 * older in-flight request can never overwrite a newer click.
 */
export function useReplyFeedback(threadId: string, transport: FeedbackClient = apiClient, onError: (message: string) => void = (message) => toast.error(message)) {
	const byMessage = ref(new Map<string, Rating>());
	const confirmed = new Map<string, Rating>();
	const sequence = new Map<string, number>();

	function setShown(messageId: string, rating: Rating | undefined) {
		const next = new Map(byMessage.value);
		if (rating) next.set(messageId, rating);
		else next.delete(messageId);
		byMessage.value = next;
	}

	async function load() {
		try {
			const votes = await transport.load(threadId);
			const next = new Map(byMessage.value);
			for (const [messageId, rating] of Object.entries(votes)) {
				confirmed.set(messageId, rating);
				// Never overwrite a reply the person already clicked while the load was in flight.
				if (!sequence.has(messageId)) next.set(messageId, rating);
			}
			byMessage.value = next;
		} catch {
			// Feedback is optional: a failed initial read leaves the chat usable.
		}
	}

	async function toggle(messageId: string, rating: Rating) {
		const next: Rating | undefined = byMessage.value.get(messageId) === rating ? undefined : rating;
		const mine = (sequence.get(messageId) ?? 0) + 1;
		sequence.set(messageId, mine);
		setShown(messageId, next);

		try {
			if (next) await transport.vote(threadId, messageId, next);
			else await transport.clear(threadId, messageId);
			if (sequence.get(messageId) !== mine) return;
			if (next) confirmed.set(messageId, next);
			else confirmed.delete(messageId);
		} catch {
			if (sequence.get(messageId) !== mine) return;
			setShown(messageId, confirmed.get(messageId));
			onError("Feedback could not be saved.");
		}
	}

	return { byMessage, load, toggle };
}
