import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { closeOpenCalls, useMessageQueue, waitingOnPerson, type Queued } from "./message-queue";

let threadCount = 0;
const item = (id: string, fields: Partial<Queued> = {}): Queued => ({ id, text: id, files: [], skills: [], citations: [], web: { web: "off" }, ...fields });

function setup() {
	const busy = ref(true);
	const ready = ref(false);
	const outOfCredits = ref(false);
	const sent: string[] = [];
	const send = vi.fn((queued: Queued) => void sent.push(queued.id));
	const stopReply = vi.fn(() => Promise.resolve());
	const queue = useMessageQueue(`thread-${++threadCount}`, { busy, ready, outOfCredits, send, stopReply });
	/** The reply ended: the chat can send again. */
	const settle = async () => {
		busy.value = false;
		ready.value = true;
		await nextTick();
		vi.runAllTimers();
	};
	return { busy, ready, outOfCredits, sent, send, stopReply, queue, settle };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useMessageQueue", () => {
	it("sends at once when nothing is on its way", async () => {
		const { busy, queue, sent } = setup();
		busy.value = false;
		await queue.send(item("a"));
		expect(sent).toEqual(["a"]);
		expect(queue.items.value).toEqual([]);
	});

	it("queues during a reply and sends the first when it ends", async () => {
		const { queue, sent, settle } = setup();
		await queue.send(item("a", { files: [{ type: "file", mediaType: "text/plain", url: "x" }] }));
		await queue.send(item("b"));
		expect(queue.items.value).toEqual([
			{ id: "a", text: "a", files: 1 },
			{ id: "b", text: "b", files: 0 },
		]);
		await settle();
		expect(sent).toEqual(["a"]);
		expect(queue.items.value.map((each) => each.id)).toEqual(["b"]);
	});

	it("labels an item with no text by its skills and quotes", async () => {
		const { queue } = setup();
		const citation = { text: "a quote", start: 0, end: 7, prefix: "", suffix: "", messageId: "m" };
		await queue.send(item("a", { text: "", skills: ["memo"], citations: [citation] }));
		expect(queue.items.value[0]?.text).toBe("$memo “a quote”");
	});

	it("holds the queue after Stop until the next send", async () => {
		const { busy, queue, sent, settle, stopReply } = setup();
		await queue.send(item("a"));
		queue.stop();
		expect(stopReply).toHaveBeenCalled();
		await settle();
		expect(sent).toEqual([]);
		busy.value = false;
		await queue.send(item("now"));
		expect(sent).toEqual(["now"]);
	});

	it("stops without pausing an empty queue", async () => {
		const { queue, sent, settle } = setup();
		queue.stop();
		await settle();
		await queue.send(item("a"));
		expect(sent).toEqual(["a"]);
	});

	it("waits while out of credits, or while the first item is edited", async () => {
		const { outOfCredits, queue, sent, settle } = setup();
		await queue.send(item("a"));
		outOfCredits.value = true;
		await settle();
		expect(sent).toEqual([]);
		queue.editing.value = "a";
		outOfCredits.value = false;
		await nextTick();
		vi.runAllTimers();
		expect(sent).toEqual([]);
		queue.editing.value = null;
		await nextTick();
		vi.runAllTimers();
		expect(sent).toEqual(["a"]);
	});

	it("does not send when the chat is no longer ready by the next tick", async () => {
		const { busy, queue, ready, sent } = setup();
		await queue.send(item("a"));
		busy.value = false;
		ready.value = true;
		await nextTick();
		ready.value = false;
		vi.runAllTimers();
		expect(sent).toEqual([]);
		expect(queue.items.value.map((each) => each.id)).toEqual(["a"]);
	});

	it("steers: stops the reply and sends the item now", async () => {
		const { queue, sent, stopReply } = setup();
		await queue.send(item("a"));
		await queue.send(item("b"));
		await queue.steer("b");
		expect(stopReply).toHaveBeenCalled();
		expect(sent).toEqual(["b"]);
		expect(queue.items.value.map((each) => each.id)).toEqual(["a"]);
		await queue.steer("missing");
		expect(sent).toEqual(["b"]);
	});

	it("steers without stopping when nothing is on its way", async () => {
		const { busy, queue, sent, stopReply } = setup();
		await queue.send(item("a"));
		busy.value = false;
		await queue.steer("a");
		expect(stopReply).not.toHaveBeenCalled();
		expect(sent).toEqual(["a"]);
	});

	it("removes, edits and reorders items", async () => {
		const { queue } = setup();
		for (const id of ["a", "b", "c"]) await queue.send(item(id));
		expect(queue.remove("b")?.id).toBe("b");
		expect(queue.remove("b")).toBeUndefined();
		queue.update("a", "edited");
		queue.update("missing", "x");
		expect(queue.items.value[0]?.text).toBe("edited");
		queue.reorder(["c", "missing", "a"]);
		expect(queue.items.value.map((each) => each.id)).toEqual(["c", "a"]);
	});

	it("keeps a thread's queue across uses", async () => {
		const options = { busy: ref(true), ready: ref(false), outOfCredits: ref(false), send: vi.fn(), stopReply: () => Promise.resolve() };
		await useMessageQueue("shared", options).send(item("kept"));
		expect(useMessageQueue("shared", options).items.value.map((each) => each.id)).toEqual(["kept"]);
	});
});

describe("waitingOnPerson", () => {
	const assistant = (parts: unknown[]): UIMessage => ({ id: "a", role: "assistant", parts: parts as UIMessage["parts"] });

	it("is true for an approval, a question or a plan", () => {
		expect(waitingOnPerson([assistant([{ type: "tool-web_fetch", state: "approval-requested" }])])).toBe(true);
		expect(waitingOnPerson([assistant([{ type: "tool-ask_user", state: "input-available" }])])).toBe(true);
		expect(waitingOnPerson([assistant([{ type: "tool-propose_plan", state: "input-available" }])])).toBe(true);
	});

	it("is false otherwise", () => {
		expect(waitingOnPerson([])).toBe(false);
		expect(waitingOnPerson([{ id: "u", role: "user", parts: [] }])).toBe(false);
		expect(waitingOnPerson([assistant([{ type: "text", text: "hi" }])])).toBe(false);
		expect(waitingOnPerson([assistant([{ type: "tool-web_search", state: "input-available" }])])).toBe(false);
		expect(waitingOnPerson([assistant([{ type: "tool-ask_user", state: "output-available" }])])).toBe(false);
	});

	it("re-exports closeOpenCalls", () => {
		expect(typeof closeOpenCalls).toBe("function");
	});
});
