import { afterEach, describe, expect, it, vi } from "vitest";
import { clearReplyFeedbackCache, useReplyFeedback, type FeedbackClient, type Rating } from "./reply-feedback";
import { toast } from "./toasts";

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

	it("ignores a late resolve after a newer toggle", async () => {
		const first = deferred();
		const second = deferred();
		let count = 0;
		const transport: FeedbackClient = {
			load: async () => ({}),
			vote: async () => {
				count++;
				return count === 1 ? first.promise : second.promise;
			},
			clear: async () => {},
		};
		const fb = useReplyFeedback("t1", transport, () => {});
		const p1 = fb.toggle("msg-1", "up");
		const p2 = fb.toggle("msg-1", "down");
		second.resolve();
		await p2;
		first.resolve();
		await p1;
		expect(fb.byMessage.value.get("msg-1")).toBe("down");
	});

	it("swallows initial load failures and does not overwrite clicks made during load", async () => {
		const failing: FeedbackClient = {
			load: async () => {
				throw new Error("offline");
			},
			vote: async () => {},
			clear: async () => {},
		};
		const fbFail = useReplyFeedback("t1", failing, () => {});
		await fbFail.load();
		expect(fbFail.byMessage.value.size).toBe(0);

		const loadWait = deferred();
		const transport: FeedbackClient = {
			load: async () => {
				await loadWait.promise;
				return { "msg-1": "up", "msg-2": "down" };
			},
			vote: async () => {},
			clear: async () => {},
		};
		const fb = useReplyFeedback("t1", transport, () => {});
		const loading = fb.load();
		await fb.toggle("msg-1", "down");
		loadWait.resolve();
		await loading;
		expect(fb.byMessage.value.get("msg-1")).toBe("down");
		expect(fb.byMessage.value.get("msg-2")).toBe("down");
	});

	describe("default transport and error handler", () => {
		afterEach(() => {
			clearReplyFeedbackCache();
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		});

		it("shows the saved votes of a load on its way when a vote fails meanwhile", async () => {
			const votes = Promise.withResolvers<Response>();
			vi.stubGlobal(
				"fetch",
				vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
					(init?.method ?? "GET") === "GET" ? votes.promise : Promise.resolve(Response.json({ error: "boom" }, { status: 500 })),
				),
			);
			vi.spyOn(toast, "error").mockImplementation(() => {});

			const fb = useReplyFeedback("t1");
			const loading = fb.load();
			await fb.toggle("msg-1", "up");
			votes.resolve(Response.json({ feedback: { "msg-2": "down" } }));
			await loading;
			expect([...fb.byMessage.value]).toEqual([["msg-2", "down"]]);
		});

		it("calls the feedback API endpoints for load, vote, and clear, and reports errors via toast", async () => {
			const calls: { url: string; method: string; body?: string }[] = [];
			let failNext = false;
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
					const method = init?.method ?? "GET";
					calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
					if (failNext) {
						return new Response(JSON.stringify({ error: "boom" }), { status: 500, headers: { "Content-Type": "application/json" } });
					}
					if (method === "GET") {
						return new Response(JSON.stringify({ feedback: { "msg-1": "up" } }), { status: 200, headers: { "Content-Type": "application/json" } });
					}
					return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
				}),
			);
			const toastError = vi.spyOn(toast, "error").mockImplementation(() => {});

			const fb = useReplyFeedback("t/1");
			await fb.load();
			expect(fb.byMessage.value.get("msg-1")).toBe("up");

			// Vote down -> PUT
			await fb.toggle("msg-1", "down");
			expect(fb.byMessage.value.get("msg-1")).toBe("down");

			// Toggle down again -> DELETE (clear)
			await fb.toggle("msg-1", "down");
			expect(fb.byMessage.value.get("msg-1")).toBeUndefined();

			// Fail next save -> calls default toast.error
			failNext = true;
			await fb.toggle("msg-1", "up");
			expect(fb.byMessage.value.get("msg-1")).toBeUndefined();
			expect(toastError).toHaveBeenCalledWith("Feedback could not be saved.");

			expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
				"GET /api/threads/t%2F1/feedback",
				"PUT /api/threads/t%2F1/feedback/msg-1",
				"DELETE /api/threads/t%2F1/feedback/msg-1",
				"PUT /api/threads/t%2F1/feedback/msg-1",
			]);
		});
	});
});
