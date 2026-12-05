/**
 * The pages that an answer from the workspace's Sources cites (AskSourcesPart.vue). An answer
 * may cite a dozen quotes, several from one page, so the reply lists each page once, with the
 * quotes it takes from that page, in the order the answer first cites it.
 */
export type Citation = { sourceId: string; sourceName: string; page: number; quote: string; valid: boolean; evidence: "text" | "image" | null };
export type CitedPlace = { key: string; sourceId: string; sourceName: string; page: number; quotes: string[]; evidence: Citation["evidence"] };

/** How many cited pages show before "Show more". */
export const SHOWN_PLACES = 3;

/** Each cited page once, with its quotes once each. A quote that failed the check is left out. */
export function citedPlaces(claims: ReadonlyArray<{ citations: ReadonlyArray<Citation> }>): CitedPlace[] {
	const byPage = new Map<string, CitedPlace>();
	for (const claim of claims) {
		for (const citation of claim.citations) {
			if (!citation.valid || !citation.sourceId) continue;
			const key = `${citation.sourceId}|${citation.page}`;
			const place = byPage.get(key) ?? { key, sourceId: citation.sourceId, sourceName: citation.sourceName, page: citation.page, quotes: [], evidence: citation.evidence };
			if (citation.quote && !place.quotes.includes(citation.quote)) place.quotes.push(citation.quote);
			byPage.set(key, place);
		}
	}
	return [...byPage.values()];
}
