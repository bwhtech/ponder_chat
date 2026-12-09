import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { withoutRecoveredFailures } from "./recovered-steps";

const failedRead = (url: string) => ({ type: "tool-web_fetch", toolCallId: url, state: "output-available", input: { url }, output: { url, error: "Could not read the page" } });
const answer = { type: "text", text: "The Uplift V3 barely moved." };
const reply = (...parts: unknown[]) => ({ id: "r", role: "assistant", parts }) as UIMessage;
const asked = (text: string) => ({ id: "q", role: "user", parts: [{ type: "text", text }] }) as UIMessage;

describe("withoutRecoveredFailures", () => {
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
});
