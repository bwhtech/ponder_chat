/**
 * Pure tool-name constants and URL-normalization helpers for web search and page reading.
 * Shared between server and browser without pulling Zod or server code into the client bundle.
 */
export const WEB_SEARCH = "web_search";
export const WEB_FETCH = "web_fetch";
/** In a workspace chat with the web off: shows the person a button that searches the web for their question. */
export const OFFER_WEB_SEARCH = "offer_web_search";

/**
 * An address as a key that ignores what does not change the page: the scheme, "www.",
 * the fragment and a slash at the end. The query stays, since data can go out in it.
 */
export function pageKey(address: string): string | null {
	try {
		const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		const host = url.host.replace(/^www\./, "");
		const path = url.pathname.replace(/\/+$/, "");
		return `${host}${path}${url.search}`;
	} catch {
		return null;
	}
}

/** Addresses in what the person typed, with or without https://, such as "vuejs.org/guide". */
const ADDRESS = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s<>"'`]*)?/gi;
/** Punctuation that ends a sentence, not the address. */
const TRAILING = /[.,;:!?)\]}'"*_]+$/;

export function addressesIn(text: string): string[] {
	return [...text.matchAll(ADDRESS)].map((match) => match[0].replace(TRAILING, ""));
}
