import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { computed } from "vue";
import { threadMarkdown } from "../export-markdown";
import { closeOpenCalls, waitingOnPerson } from "../message-queue";
import { withoutRecoveredFailures } from "../recovered-steps";
import { displayOf } from "../tool-lines";
import { webToolRegistry } from "./builtins";
import { createWebToolRegistry, type WebTool } from "./registry";

// models.ts draws with the component library, which does not load here.
vi.mock("../models", () => ({ modelName: () => undefined }));

const plain = (name: string): WebTool => ({ name, display: "folding" });
const reply = (...parts: unknown[]): UIMessage => ({ id: "r", role: "assistant", parts: parts as UIMessage["parts"] });

describe("createWebToolRegistry", () => {
	it("starts empty, apart from the app's own", () => {
		const registry = createWebToolRegistry();
		expect(registry.list()).toEqual([]);
		registry.register(plain("only_here"));
		expect(webToolRegistry.get("only_here")).toBeUndefined();
		expect(webToolRegistry.get("web_search")).toBeDefined();
	});

	it("tells its readers when a tool comes or goes", () => {
		const registry = createWebToolRegistry();
		const names = computed(() => registry.list().map((tool) => tool.name));
		const display = computed(() => registry.get("a")?.display);
		const revision = computed(() => registry.snapshot().revision);
		expect(names.value).toEqual([]);
		expect(display.value).toBeUndefined();
		const before = revision.value;

		const remove = registry.register(plain("a"));
		registry.register(plain("b"));
		expect(names.value).toEqual(["a", "b"]);
		expect(display.value).toBe("folding");
		expect(revision.value).not.toBe(before);

		remove();
		expect(names.value).toEqual(["b"]);
		expect(display.value).toBeUndefined();
		expect(registry.unregister("b")).toBe(true);
		expect(registry.unregister("b")).toBe(false);
		expect(names.value).toEqual([]);
	});

	it("refuses a name that is taken, and keeps the first tool", () => {
		const registry = createWebToolRegistry();
		registry.register(plain("a"));
		const before = registry.snapshot();
		expect(() => registry.register({ name: "a", display: "card" })).toThrow('"a" is already registered');
		expect(registry.snapshot()).toEqual(before);
	});

	it("does not take out a later tool of the same name", () => {
		const registry = createWebToolRegistry();
		const remove = registry.register(plain("a"));
		registry.unregister("a");
		registry.register({ name: "a", display: "card" });
		remove();
		expect(registry.get("a")?.display).toBe("card");
	});
});

describe("the readers of the app's registry", () => {
	it("follow a tool that is registered, and forget it after", () => {
		const failed = { type: "tool-lookup", toolCallId: "1", state: "output-error", input: { term: "tea" }, errorText: "No" };
		const asking = { type: "tool-lookup", toolCallId: "2", state: "input-available", input: {} };
		const watching = { type: "tool-watch", toolCallId: "3", state: "input-available", input: {} };
		const text = { type: "text", text: "Tea it is." };
		const message = reply(failed, text);
		expect(displayOf(failed)).toBe("folding");
		expect(withoutRecoveredFailures(message, undefined)).toBe(message);
		expect(waitingOnPerson([reply(asking)])).toBe(false);

		const removals = [
			webToolRegistry.register({
				name: "lookup",
				display: "card",
				openCall: "question",
				toMarkdown: ({ input }) => `> Looked up ${String(input?.term)}`,
				suppressRecoveredFailure: (_part, { endsReply }) => !endsReply,
			}),
			webToolRegistry.register({ name: "watch", display: "standing", openCall: "ignore" }),
		];
		try {
			expect(displayOf(failed)).toBe("card");
			expect(threadMarkdown("T", [message])).toContain("> Looked up tea");
			expect(withoutRecoveredFailures(message, undefined).parts).toEqual([text]);
			expect(withoutRecoveredFailures(reply(failed), undefined).parts).toEqual([failed]);
			expect(waitingOnPerson([reply(asking)])).toBe(true);
			expect(closeOpenCalls([reply(asking, watching)])?.[0]?.parts).toMatchObject([
				{ state: "output-error", errorText: "The person sent a new message instead of answering." },
				watching,
			]);
			expect(waitingOnPerson([reply({ ...watching, state: "approval-requested" })])).toBe(false);
		} finally {
			for (const remove of removals) remove();
		}

		expect(displayOf(failed)).toBe("folding");
		expect(threadMarkdown("T", [message])).not.toContain("Looked up");
		expect(withoutRecoveredFailures(message, undefined)).toBe(message);
	});
});
