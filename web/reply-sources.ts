import type { UIMessage } from "ai";
import { collectCitations, type CitationSource } from "frappe-ui-ai-elements";
import { citedDocuments, type Citation, type CitedDocument, type KeyPage } from "./workspaces/cited-places";
import { namedPages } from "./workspaces/named-pages";

/**
 * Everything a finished reply rests on, for its list in the side panel
 * (side-panel/ReplySourcesPanel.vue): the web pages it links to, in the order it does, the
 * other pages its searches found, and the pages of the workspace's documents it cites. All of
 * them come from what the tools returned, never from the reply's own words.
 */
export type ReplySources = { cited: CitationSource[]; found: CitationSource[]; documents: CitedDocument[] };

type SourcesAnswer = { found?: boolean; claims?: { citations: Citation[] }[]; keyPages?: KeyPage[] | null };

export function replySources(message: UIMessage): ReplySources {
	const pages = [...collectCitations(message).values()];
	return {
		cited: pages.filter((page) => page.number).sort((a, b) => a.number! - b.number!),
		found: pages.filter((page) => !page.number),
		documents: withoutRepeats([...answeredFrom(message), ...namedPages(message)]),
	};
}

export function sourceCount({ cited, found, documents }: ReplySources) {
	return cited.length + found.length + documents.length;
}

/** The documents that checked answers cite (ask_sources). */
function answeredFrom(message: UIMessage) {
	return message.parts.flatMap((part) => {
		if (part.type !== "tool-ask_sources" || !("state" in part) || part.state !== "output-available") return [];
		const answer = part.output as SourcesAnswer | undefined;
		return answer?.found ? citedDocuments(answer.claims ?? [], answer.keyPages ?? null) : [];
	});
}

/** One line for each document, with each of its pages once. The first mention of a page has its quotes. */
function withoutRepeats(documents: CitedDocument[]): CitedDocument[] {
	const bySource = new Map<string, CitedDocument>();
	for (const document of documents) {
		const known = bySource.get(document.sourceId);
		const pages = new Set(known?.places.map((place) => place.key));
		bySource.set(document.sourceId, { ...document, places: [...(known?.places ?? []), ...document.places.filter((place) => !pages.has(place.key))] });
	}
	return [...bySource.values()];
}
