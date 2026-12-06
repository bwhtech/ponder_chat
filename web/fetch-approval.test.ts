import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { fetchApprovalQuestion } from "./fetch-approval";

function assistant(parts: unknown[]): UIMessage {
	return { id: "a", role: "assistant", parts: parts as UIMessage["parts"] };
}

const waiting = (url: unknown) => ({ type: "tool-web_fetch", toolCallId: "c", state: "approval-requested", input: { url } });

describe("fetchApprovalQuestion", () => {
	it("shows the one address that waits, in full", () => {
		const question = fetchApprovalQuestion([assistant([{ type: "text", text: "hi" }, waiting("https://example.com/a")])]);
		expect(question).toBe("Allow Ponder to read https://example.com/a? You did not give this address, and no search found it.");
	});

	it("cuts a very long address", () => {
		const url = `https://example.com/${"x".repeat(400)}`;
		const question = fetchApprovalQuestion([assistant([waiting(url)])]);
		expect(question).toContain(`${url.slice(0, 300)}…?`);
		expect(question).not.toContain(url);
	});

	it("names no address when none or several wait", () => {
		const generic = "Allow Ponder to read this page? You did not give this address, and no search found it. Show details has its address.";
		expect(fetchApprovalQuestion([])).toBe(generic);
		expect(fetchApprovalQuestion([assistant([waiting("https://a.test"), waiting("https://b.test")])])).toBe(generic);
		expect(fetchApprovalQuestion([assistant([waiting(42)])])).toBe(generic);
		expect(fetchApprovalQuestion([assistant([{ type: "tool-web_fetch", toolCallId: "c", state: "output-available", input: { url: "x" } }])])).toBe(generic);
		expect(fetchApprovalQuestion([assistant([{ type: "tool-web_fetch", toolCallId: "c", state: "approval-requested" }])])).toBe(generic);
		expect(fetchApprovalQuestion([assistant([{ type: "tool-web_fetch" }])])).toBe(generic);
	});
});
