import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { namedPages } from "./named-pages";

const pages = (sourceName: string, ...numbers: number[]) => ({
	type: "tool-read_pages",
	state: "output-available",
	output: { sourceId: sourceName, sourceName, pages: numbers.map((page) => ({ page })) },
});
const passage = (sourceName: string, page: number) => ({
	type: "tool-search_sources",
	state: "output-available",
	output: { passages: [{ sourceId: sourceName, sourceName, page }] },
});

function named(text: string, ...tools: unknown[]) {
	const message = { id: "a", role: "assistant", parts: [...tools, { type: "text", text }] } as UIMessage;
	return namedPages(message).map((document) => [document.sourceName, document.places.map((place) => place.page)]);
}

describe("the pages a reply names", () => {
	it("reads single pages, ranges and lists", () => {
		expect(named("One (p. 1). Two (pp. 3–4). Three: pages 6, 7 and 9.", pages("Plan.pdf", 1, 2, 3, 4, 5, 6, 7, 8, 9))).toEqual([["Plan.pdf", [1, 3, 4, 6, 7, 9]]]);
	});

	it("leaves out a page that no tool returned", () => {
		expect(named("See p. 2 and p. 8.", pages("Plan.pdf", 1, 2))).toEqual([["Plan.pdf", [2]]]);
		expect(named("See p. 2.")).toEqual([]);
	});

	it("gives a page to the document named before it, or right after it", () => {
		const read = [pages("Asha's Plan.pdf", 1, 2), passage("Budget.pdf", 2)];
		expect(named("Hiring first (*Asha’s Plan.pdf*, p. 1), then page 2 of “Budget”.", ...read)).toEqual([
			["Asha's Plan.pdf", [1]],
			["Budget.pdf", [2]],
		]);
	});

	it("knows a Word or Excel file named without its extension", () => {
		const read = [pages("Leave policy.docx", 2), pages("Budget.xlsx", 1)];
		expect(named("Leave policy, p. 2. Budget, p. 1.", ...read)).toEqual([
			["Leave policy.docx", [2]],
			["Budget.xlsx", [1]],
		]);
	});

	it("does not take a longer name for the shorter one inside it", () => {
		expect(named("Team Notes.pdf, p. 1", pages("Notes.pdf", 1), pages("Team Notes.pdf", 1))).toEqual([["Team Notes.pdf", [1]]]);
	});

	it("leaves out a page when several documents were read and none is named", () => {
		expect(named("It is on p. 1.", pages("Plan.pdf", 1), pages("Budget.pdf", 1))).toEqual([]);
	});
});
