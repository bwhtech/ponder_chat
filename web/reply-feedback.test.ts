import { describe, expect, it } from "vitest";
import { useReplyFeedback, type FeedbackClient, type Rating } from "./reply-feedback";

function deferred() {
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("useReplyFeedback", () => {
	it("loads saved votes and toggles optimistically, removing on a second click", async () => {
		const calls: string[] = [];
		const transport: FeedbackClient = {
			load: async () => ({ "msg-1": "up" }),
			vote: async (_threadId, messageId, rating) => {
				calls.push(`vote:${messageId}:${rating}`);
			},
			clear: async (_threadId, messageId) => {
				calls.push(`clear:${messageId}`);
			},
		};
		const fb = useReplyFeedback("t1", transport, () => {});
		await fb.load();
		expect(fb.byMessage.value.get("msg-1")).toBe("up");

		// Switch up -> down
		const switching = fb.toggle("msg-1", "down");
		expect(fb.byMessage.value.get("msg-1")).toBe("down");
		await switching;

		// Click down again -> removes vote
		const clearing = fb.toggle("msg-1", "down");
		expect(fb.byMessage.value.get("msg-1")).toBeUndefined();
		await clearing;

		expect(calls).toEqual(["vote:msg-1:down", "clear:msg-1"]);
	});

	it("rolls back to the confirmed vote and reports an error when saving fails", async () => {
		const errors: string[] = [];
		const transport: FeedbackClient = {
			load: async () => ({ "msg-1": "up" }),
			vote: async () => {
				throw new Error("network");
			},
			clear: async () => {
				throw new Error("network");
			},
		};
		const fb = useReplyFeedback("t1", transport, (msg) => errors.push(msg));
		await fb.load();
		await fb.toggle("msg-1", "down");
		expect(fb.byMessage.value.get("msg-1")).toBe("up");
		expect(errors).toEqual(["Feedback could not be saved."]);
	});

	it("keeps the latest click when an earlier request settles or fails later", async () => {
		const first = deferred();
		const second = deferred();
		let count = 0;
		const errors: string[] = [];
		const transport: FeedbackClient = {
			load: async () => ({}),
			vote: async (_threadId, _messageId, _rating: Rating) => {
				count++;
				return count === 1 ? first.promise : second.promise;
			},
			clear: async () => {},
		};
		const fb = useReplyFeedback("t1", transport, (msg) => errors.push(msg));
		const p1 = fb.toggle("msg-1", "up");
		const p2 = fb.toggle("msg-1", "down");
		expect(fb.byMessage.value.get("msg-1")).toBe("down");

		second.resolve();
		await p2;
		first.reject(new Error("late failure"));
		await p1;

		expect(fb.byMessage.value.get("msg-1")).toBe("down");
		expect(errors).toEqual([]);
	});
});
