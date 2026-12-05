import { describe, expect, it } from "vitest";
import { type Citation, citedPlaces } from "./cited-places";

const cite = (page: number, quote: string, more: Partial<Citation> = {}): Citation => ({ sourceId: "hr", sourceName: "hr.pdf", page, quote, valid: true, evidence: "text", ...more });

describe("the pages an answer cites", () => {
	it("lists each page once, in the order the answer first cites it, with its quotes once each", () => {
		const places = citedPlaces([
			{ citations: [cite(105, "the penalty of 40%"), cite(105, "included in Group redundancy pay")] },
			{ citations: [cite(85, "two weeks' pay"), cite(105, "the penalty of 40%")] },
			{ citations: [cite(16, "divided by 52"), cite(85, "at least one year's service")] },
		]);
		expect(places.map((place) => [place.page, place.quotes])).toEqual([
			[105, ["the penalty of 40%", "included in Group redundancy pay"]],
			[85, ["two weeks' pay", "at least one year's service"]],
			[16, ["divided by 52"]],
		]);
	});

	it("keeps the same page of two documents apart, and leaves out a quote that failed the check", () => {
		const places = citedPlaces([{ citations: [cite(2, "a"), cite(2, "b", { sourceId: "sec", sourceName: "sec.pdf" }), cite(3, "c", { valid: false })] }]);
		expect(places.map((place) => `${place.sourceName} ${place.page}`)).toEqual(["hr.pdf 2", "sec.pdf 2"]);
	});

	it("keeps a page read from its picture, which has no quote", () => {
		expect(citedPlaces([{ citations: [cite(7, "", { evidence: "image" })] }])).toEqual([{ key: "hr|7", sourceId: "hr", sourceName: "hr.pdf", page: 7, quotes: [], evidence: "image" }]);
	});
});
