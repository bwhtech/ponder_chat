import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { withoutRecoveredFailures } from "./recovered-steps";

const failedRead = (url: string) => ({ type: "tool-web_fetch", toolCallId: url, state: "output-available", input: { url }, output: { url, error: "Could not read the page" } });
const answer = { type: "text", text: "The Uplift V3 barely moved." };
const reply = (...parts: unknown[]) => ({ id: "r", role: "assistant", parts }) as UIMessage;
const asked = (text: string) => ({ id: "q", role: "user", parts: [{ type: "text", text }] }) as UIMessage;

describe("withoutRecoveredFailures", () => {
	it("keeps a Sources error out of the chat while answering and after a rephrased ask succeeds", () => {
		const failed = { type: "tool-ask_sources", toolCallId: "a", state: "output-error", input: { question: "Tea?" }, errorText: "JSON Parse error" };
		const boundary = { type: "step-start" };
		const message = reply(failed, boundary);
		expect(withoutRecoveredFailures(message, undefined, true).parts).toEqual([boundary]);
		expect(message.parts).toEqual([failed, boundary]);

		const success = { type: "tool-ask_sources", toolCallId: "b", state: "output-available", input: { question: "Is tea available?" }, output: { found: true } };
		expect(withoutRecoveredFailures(reply(failed, boundary, success), undefined).parts).toEqual([boundary, success]);
	});

	it("keeps just the last Sources failure when the reply finishes without a Sources result", () => {
		const first = { type: "tool-ask_sources", toolCallId: "a", state: "output-error", errorText: "Failed" };
		const last = { ...first, toolCallId: "b" };
		const fallback = { type: "text", text: "I couldn't check the handbook." };
		expect(withoutRecoveredFailures(reply(first, last, fallback), undefined).parts).toEqual([last, fallback]);
	});

	it("leaves out a failed read that the reply went on past", () => {
		const shown = withoutRecoveredFailures(reply(failedRead("https://deskreviews.example/uplift-v3"), answer), asked("How steady is the Uplift V3?"));
		expect(shown.parts).toEqual([answer]);
	});

	it("keeps a failed read of a page the person named", () => {
		const message = reply(failedRead("https://northwind.example/blog/desk-setup"), answer);
		expect(withoutRecoveredFailures(message, asked("Sum up northwind.example/blog/desk-setup"))).toBe(message);
	});

	it("keeps a failure the reply ends on", () => {
		const message = reply(failedRead("https://deskreviews.example/uplift-v3"), { type: "step-start" });
		expect(withoutRecoveredFailures(message, asked("How steady is the Uplift V3?"))).toBe(message);
	});

	it("returns the same object reference for repeated non-streaming calls", () => {
		const message = reply(failedRead("https://deskreviews.example/uplift-v3"), answer);
		const prompt = asked("How steady is the Uplift V3?");
		const first = withoutRecoveredFailures(message, prompt, false);
		const second = withoutRecoveredFailures(message, prompt, false);
		expect(first).toBe(second);
		expect(first.parts).toEqual([answer]);
	});
});
