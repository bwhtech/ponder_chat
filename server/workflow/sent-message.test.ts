import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { MAX_FILES_PER_MESSAGE, refusedMessage } from "./sent-message.ts";

const file = (url: string) => ({ type: "file" as const, url, mediaType: "application/pdf", filename: "a.pdf" });
const user = (...parts: UIMessage["parts"]): UIMessage => ({ id: "u1", role: "user", parts: [{ type: "text", text: "Read this" }, ...parts] });

describe("refusedMessage", () => {
	it("takes links to the person's uploads", () => {
		expect(refusedMessage(user(file("/api/files/AbC_d-12"), file("/api/files/xyz")))).toBeUndefined();
	});

	it("refuses a file that links anywhere else: the server would fetch it on every call", () => {
		for (const url of ["https://example.com/huge.pdf", "http://10.0.0.1/x", "data:application/pdf;base64,AAAA", "/api/files/../admin", "/api/files/"]) {
			expect(refusedMessage(user(file(url))), url).toMatch(/can't be attached/);
		}
	});

	it("refuses more files than a message may carry", () => {
		const files = Array.from({ length: MAX_FILES_PER_MESSAGE + 1 }, () => file("/api/files/same"));
		expect(refusedMessage(user(...files))).toMatch(/at most/);
	});

	it("checks only the person's message: a reply's files are the model's", () => {
		expect(refusedMessage({ id: "a1", role: "assistant", parts: [file("https://example.com/x.png")] })).toBeUndefined();
		expect(refusedMessage(undefined)).toBeUndefined();
	});
});
