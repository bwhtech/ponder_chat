import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import { useThinking } from "./thinking";

const user = (text: string): UIMessage => ({ id: "u", role: "user", parts: [{ type: "text", text }] });
const assistant = (parts: unknown[], metadata?: unknown): UIMessage => ({ id: "a", role: "assistant", parts: parts as UIMessage["parts"], metadata });

function setup(messages: UIMessage[], busy = true) {
	const scope = effectScope();
	const busyRef = ref(busy);
	const messagesRef = shallowRef(messages);
	const result = scope.run(() => useThinking(busyRef, messagesRef));
	if (!result) throw new Error("no result");
	return { scope, busy: busyRef, messages: messagesRef, ...result };
}

/** Lets the watchers run, then moves the clock. */
async function wait(ms: number) {
	await nextTick();
	vi.advanceTimersByTime(ms);
	await nextTick();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useThinking", () => {
	it("shows Thinking after a short quiet, then counts the seconds", async () => {
		const { thinking, text, scope } = setup([user("hi")]);
		expect(thinking.value).toBe(false);
		await wait(299);
		expect(thinking.value).toBe(false);
		await wait(1);
		expect(thinking.value).toBe(true);
		expect(text.value).toBe("Thinking");
		await wait(5_000);
		expect(text.value).toBe("Thinking for 5s");
		await wait(60_000);
		expect(text.value).toBe("Thinking for 1m 05s");
		scope.stop();
	});

	it("hides when the reply ends", async () => {
		const { thinking, busy } = setup([user("hi")]);
		await wait(300);
		expect(thinking.value).toBe(true);
		busy.value = false;
		await nextTick();
		expect(thinking.value).toBe(false);
	});

	it("does not show while idle or while the person is asked", async () => {
		expect(await shown([user("hi")], false)).toBe(false);
		expect(await shown([assistant([{ type: "tool-ask_user", state: "input-available" }])])).toBe(false);
	});

	it("does not show while text, reasoning or a tool moves", async () => {
		expect(await shown([assistant([{ type: "reasoning", text: "x", state: "streaming" }])])).toBe(false);
		expect(await shown([assistant([{ type: "tool-web_search", state: "input-streaming" }])])).toBe(false);
		expect(await shown([assistant([{ type: "dynamic-tool", state: "input-available" }])])).toBe(false);
		expect(await shown([assistant([{ type: "tool-ask_sources", state: "output-available", preliminary: true }])])).toBe(false);
	});

	it("shows between steps and after a tool returns", async () => {
		expect(await shown([assistant([])])).toBe(true);
		expect(await shown([assistant([{ type: "text", text: "done", state: "done" }])])).toBe(true);
		expect(await shown([assistant([{ type: "tool-web_search", state: "output-available" }])])).toBe(true);
		expect(await shown([assistant([{ type: "step-start" }])])).toBe(true);
	});

	it("stays under folded steps while the next ones think and run", async () => {
		const found = { type: "tool-search_sources", toolCallId: "1", state: "output-available" };
		const thought = { type: "reasoning", text: "x", state: "done" };
		const { thinking, messages } = setup([assistant([thought, found])]);
		await wait(300);
		for (const next of [
			{ ...thought, state: "streaming" },
			{ ...found, toolCallId: "2", state: "input-available" },
		]) {
			messages.value = [assistant([thought, found, next])];
			await nextTick();
			expect(thinking.value).toBe(true);
		}
		messages.value = [assistant([thought, found, { type: "tool-ask_sources", toolCallId: "3", state: "input-available" }])];
		await nextTick();
		expect(thinking.value).toBe(false);
	});

	it("shows when streaming text stalls, and hides when it moves again", async () => {
		const streaming = (text: string) => assistant([{ type: "text", text, state: "streaming" }]);
		const { thinking, messages } = setup([streaming("Hel")]);
		await wait(1_000);
		expect(thinking.value).toBe(false);
		messages.value = [streaming("Hello")];
		await wait(1_000);
		expect(thinking.value).toBe(false);
		await wait(500);
		await wait(300);
		expect(thinking.value).toBe(true);
		messages.value = [streaming("Hello, world")];
		await nextTick();
		await nextTick();
		expect(thinking.value).toBe(false);
	});

	it("says what the reply is doing", async () => {
		const compacting = setup([assistant([{ type: "data-compaction", data: { state: "running" } }])]);
		await wait(300);
		expect(compacting.text.value).toBe("Compacting earlier messages");

		const research: UIMessage = { ...user("dig"), metadata: { web: "research" } };
		const researching = setup([research]);
		await wait(300);
		expect(researching.text.value).toBe("Researching");
		await wait(42_000);
		expect(researching.text.value).toBe("Researching for 42s");
	});
});

async function shown(messages: UIMessage[], busy = true) {
	const { thinking, scope } = setup(messages, busy);
	await wait(300);
	const value = thinking.value;
	scope.stop();
	return value;
}
