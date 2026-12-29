import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { answeredByPerson } from "./answers";

const step = { type: "step-start" };
const questions = (state: string) => ({ type: "tool-ask_user", toolCallId: "q1", state, input: {}, output: { answers: {} } });
const call = (state: string) => ({ type: "tool-web_fetch", toolCallId: "c1", state, input: {}, approval: { id: "a1", approved: true } });
const sends = (...parts: object[]) => answeredByPerson({ messages: [{ id: "a1", role: "assistant", parts } as UIMessage] });

describe("answeredByPerson", () => {
	it("sends once the questions have answers, and the approval beside them too", () => {
		expect(sends(step, questions("input-available"))).toBe(false);
		expect(sends(step, questions("output-available"))).toBe(true);
		expect(sends(step, questions("output-available"), call("approval-requested"))).toBe(false);
		expect(sends(step, questions("output-available"), call("approval-responded"))).toBe(true);
	});

	it("sends nothing for Not now, for questions of an earlier step, or for a reply that ends on a finished tool", () => {
		expect(sends(step, questions("output-error"))).toBe(false);
		expect(sends(step, questions("output-available"), step, { type: "text", text: "Done" })).toBe(false);
		expect(sends(step, { type: "tool-ask_sources", toolCallId: "s1", state: "output-available", input: {}, output: {} })).toBe(false);
	});
});
