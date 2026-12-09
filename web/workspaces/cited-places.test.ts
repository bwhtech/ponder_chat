import { describe, expect, it } from "vitest";
import { type Citation, citedDocuments, citedPlaces } from "./cited-places";

const cite = (page: number, quote: string, more: Partial<Citation> = {}): Citation => ({ sourceId: "hr", sourceName: "hr.pdf", page, quote, valid: true, evidence: "text", ...more });
const key = (page: number, sourceId = "hr") => ({ sourceId, sourceName: `${sourceId}.pdf`, page });

const claims = [
	{ citations: [cite(85, "two weeks' pay"), cite(85, "at least one year's service")] },
	{ citations: [cite(16, "divided by 52")] },
	{ citations: [cite(105, "the penalty of 40%"), cite(105, "included in Group redundancy pay")] },
	{ citations: [cite(94, "GBP 30,000"), cite(105, "the penalty of 40%")] },
];

describe("the pages an answer cites", () => {
	it("lists each page once, with its quotes once each", () => {
		expect(citedPlaces(claims).map((place) => [place.page, place.quotes])).toEqual([
			[85, ["two weeks' pay", "at least one year's service"]],
			[16, ["divided by 52"]],
			[105, ["the penalty of 40%", "included in Group redundancy pay"]],
			[94, ["GBP 30,000"]],
		]);
	});

	it("puts RAG Max's key pages first, best first, and marks the first as the main page", () => {
		const places = citedPlaces(claims, [key(105), key(85)]);
		expect(places.map((place) => place.page)).toEqual([105, 85, 16, 94]);
		expect(places.filter((place) => place.main).map((place) => place.page)).toEqual([105]);
	});

	it("with no key pages, keeps the order the answer cites them and marks no main page", () => {
		const places = citedPlaces(claims, null);
		expect(places.map((place) => place.page)).toEqual([85, 16, 105, 94]);
		expect(places.some((place) => place.main)).toBe(false);
	});

	it("keeps the same page of two documents apart, and leaves out a quote that failed the check", () => {
		const places = citedPlaces([{ citations: [cite(2, "a"), cite(2, "b", { sourceId: "sec", sourceName: "sec.pdf" }), cite(3, "c", { valid: false })] }]);
		expect(places.map((place) => `${place.sourceName} ${place.page}`)).toEqual(["hr.pdf 2", "sec.pdf 2"]);
	});

	it("keeps a page read from its picture, which has no quote", () => {
		expect(citedPlaces([{ citations: [cite(7, "", { evidence: "image" })] }])).toEqual([{ key: "hr|7", sourceId: "hr", sourceName: "hr.pdf", page: 7, quotes: [], evidence: "image", main: false }]);
	});
});

describe("the documents an answer cites", () => {
	it("groups the pages by document, the document with the main page first", () => {
		const documents = citedDocuments([{ citations: [cite(4, "a"), cite(9, "b", { sourceId: "sec", sourceName: "sec.pdf" }), cite(2, "c")] }], [key(9, "sec"), key(2)]);
		expect(documents.map((document) => [document.sourceName, document.places.map((place) => place.page)])).toEqual([
			["sec.pdf", [9]],
			["hr.pdf", [2, 4]],
		]);
	});
});
