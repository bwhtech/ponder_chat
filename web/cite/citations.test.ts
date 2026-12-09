import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
	chosenCitations,
	CITATION_MAX_COMMENT,
	CITATION_MAX_TEXT,
	CITATION_PART,
	citationLabel,
	citationPart,
	withComment,
	type Citation,
} from "./citations";

function makeCitation(overrides: Partial<Citation> = {}): Citation {
	return {
		messageId: "msg-1",
		text: "Quoted sentence",
		start: 10,
		end: 25,
		prefix: "before ",
		suffix: " after",
		...overrides,
	};
}

describe("web/cite/citations", () => {
	it("exports citation constants and builds a citation part", () => {
		expect(CITATION_PART).toBe("data-citation");
		expect(CITATION_MAX_TEXT).toBe(8_000);
		expect(CITATION_MAX_COMMENT).toBe(8_000);

		const citation = makeCitation();
		expect(citationPart(citation)).toEqual({ type: "data-citation", data: citation });
	});

	it("extracts only valid citations from user messages", () => {
		const valid = makeCitation({ comment: "Check this" });
		expect(chosenCitations(undefined)).toEqual([]);

		const assistantMessage = {
			id: "a1",
			role: "assistant",
			parts: [citationPart(valid)],
		} as unknown as UIMessage;
		expect(chosenCitations(assistantMessage)).toEqual([]);

		const userMessage = {
			id: "u1",
			role: "user",
			parts: [
				{ type: "text", text: "hello" },
				citationPart(valid),
				{ type: CITATION_PART, data: { text: "missing id" } },
				{ type: CITATION_PART, data: null },
			],
		} as unknown as UIMessage;
		expect(chosenCitations(userMessage)).toEqual([valid]);
	});

	it("formats citation labels from comment or quote with collapsed whitespace and 64-char truncation", () => {
		expect(citationLabel(makeCitation({ text: "Line one\n\t line two" }))).toBe("Line one line two");
		expect(citationLabel(makeCitation({ text: "ignored", comment: "  My   note \n here " }))).toBe("My note here");
		expect(citationLabel(makeCitation({ text: "fallback quote", comment: "   " }))).toBe("fallback quote");

		const exact64 = "a".repeat(64);
		expect(citationLabel(makeCitation({ text: exact64 }))).toBe(exact64);

		const long65 = "b".repeat(65);
		expect(citationLabel(makeCitation({ text: long65 }))).toBe(`${"b".repeat(64)}…`);
	});

	it("adds, trims, and removes comments without mutating the input citation", () => {
		const base = makeCitation();
		const commented = withComment(base, "  Clarify this  ");
		expect(commented).toEqual({ ...base, comment: "Clarify this" });
		expect(base.comment).toBeUndefined();

		const cleared = withComment(commented, "   \n ");
		expect(cleared).toEqual(base);
		expect("comment" in cleared).toBe(false);
	});
});
