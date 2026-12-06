/**
 * The pages that an answer from the workspace's Sources cites (AskSourcesPart.vue), as one line
 * for each document with a chip for each page. An answer may cite a dozen quotes, several from
 * one page, so each page shows once, with the quotes the answer takes from it.
 *
 * The order is RAG Max's own: its key pages are the pages that hold the answer, best first. A
 * page the answer cites that is not a key page follows them, in the order the answer cites it.
 * The first key page is the one marked as the answer's main page. A document's line comes in
 * the order of its best page.
 */
export type Citation = { sourceId: string; sourceName: string; page: number; quote: string; valid: boolean; evidence: "text" | "image" | null };
export type KeyPage = { sourceId: string; sourceName: string; page: number };
export type CitedPlace = { key: string; sourceId: string; sourceName: string; page: number; quotes: string[]; evidence: Citation["evidence"]; main: boolean };
export type CitedDocument = { sourceId: string; sourceName: string; places: CitedPlace[] };

const placeKey = (sourceId: string, page: number) => `${sourceId}|${page}`;

/** Each cited page once, with its quotes once each, in RAG Max's order. A quote that failed the check is left out. */
export function citedPlaces(claims: ReadonlyArray<{ citations: ReadonlyArray<Citation> }>, keyPages: ReadonlyArray<KeyPage> | null = null): CitedPlace[] {
	const byPage = new Map<string, CitedPlace>();
	for (const claim of claims) {
		for (const citation of claim.citations) {
			if (!citation.valid || !citation.sourceId) continue;
			const key = placeKey(citation.sourceId, citation.page);
			const place = byPage.get(key) ?? { key, sourceId: citation.sourceId, sourceName: citation.sourceName, page: citation.page, quotes: [], evidence: citation.evidence, main: false };
			if (citation.quote && !place.quotes.includes(citation.quote)) place.quotes.push(citation.quote);
			byPage.set(key, place);
		}
	}
	const rank = new Map((keyPages ?? []).map((page, index) => [placeKey(page.sourceId, page.page), index]));
	const cited = [...byPage.values()];
	const ordered = cited
		.map((place, index) => ({ place, order: rank.get(place.key) ?? keyPages?.length ?? 0, index }))
		.sort((a, b) => a.order - b.order || a.index - b.index)
		.map(({ place }) => place);
	const first = keyPages?.[0];
	if (first) for (const place of ordered) place.main = place.key === placeKey(first.sourceId, first.page);
	return ordered;
}

/** The cited pages by document, each document in the order of its best page. */
export function citedDocuments(claims: ReadonlyArray<{ citations: ReadonlyArray<Citation> }>, keyPages: ReadonlyArray<KeyPage> | null = null): CitedDocument[] {
	const documents = new Map<string, CitedDocument>();
	for (const place of citedPlaces(claims, keyPages)) {
		const document = documents.get(place.sourceId) ?? { sourceId: place.sourceId, sourceName: place.sourceName, places: [] };
		document.places.push(place);
		documents.set(place.sourceId, document);
	}
	return [...documents.values()];
}
