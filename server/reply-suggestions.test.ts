import { assert, describe, it } from "@effect/vitest";
import type { UIMessage } from "ai";
import { sanitizeSuggestions, turnToSuggestFor } from "./reply-suggestions.ts";

const message = (role: "user" | "assistant", parts: UIMessage["parts"], metadata?: unknown): UIMessage => ({ id: `${role}-1`, role, parts, ...(metadata !== undefined && { metadata }) });
const text = (value: string) => [{ type: "text" as const, text: value }];

describe("sanitizeSuggestions", () => {
	it("keeps one line each, without quotes, numbering or repeats, at most three", () => {
		assert.deepStrictEqual(sanitizeSuggestions(['1. "Show an example"\nmore', "show an example", "", "- Compare the two", "Why?", "What next?"]), [
			"Show an example",
			"Compare the two",
			"Why?",
		]);
	});
});

describe("turnToSuggestFor", () => {
	it("gives no turn for a reply to deep research, or one that waits for an approval", () => {
		const asked = message("user", text("Research solar panels"), { web: "research" });
		assert.strictEqual(turnToSuggestFor([asked, message("assistant", text("Here is the report."))]), null);
		const waiting = message("assistant", [{ type: "tool-connector_call", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "a1" } }] as UIMessage["parts"]);
		assert.strictEqual(turnToSuggestFor([message("user", text("Create the issue")), waiting]), null);
	});
});
