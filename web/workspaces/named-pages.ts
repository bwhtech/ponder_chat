import type { UIMessage } from "ai";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import type { CitedDocument } from "./cited-places";

/**
 * The pages of the workspace's Sources that a reply names in its own text ("Handbook.pdf,
 * p. 3"), after it read them with search_sources or read_pages. ask_sources gives checked
 * citations with its answer (AskSourcesPart.vue); a summary or a comparison only says where
 * each fact is. A page counts only when a tool of this reply returned it, so a page the
 * model made up gets no chip.
 */
type ReadDocument = { sourceId: string; sourceName: string; pages: Set<number> };
type SourceOutput = {
	sourceId?: string;
	sourceName?: string;
	pages?: { page: number }[];
	passages?: { sourceId: string; sourceName: string; page: number }[];
};

const EXTENSION = new RegExp(`\\.(?:${Object.keys(DOCUMENT_TYPES).join("|")})$`);
/** "p. 2", "pp. 1–2", "pages 1, 3 and 5". */
const PAGES = /\b(?:pp?\.?|pages?)\s*(\d+(?:\s*(?:[-–—,&]|and)\s*\d+)*)/g;

export function namedPages(message: UIMessage): CitedDocument[] {
	const read = readDocuments(message);
	if (!read.length) return [];
	const text = plain(message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"));
	const mentions = mentionsOf(read, text);
	const named = new Map<ReadDocument, Set<number>>();
	for (const match of text.matchAll(PAGES)) {
		const document = documentOf(match, text, mentions) ?? (read.length === 1 ? read[0] : undefined);
		if (!document) continue;
		for (const page of pagesIn(match[1]!, document.pages)) named.set(document, (named.get(document) ?? new Set()).add(page));
	}
	return [...named].map(([{ sourceId, sourceName }, pages]) => ({
		sourceId,
		sourceName,
		places: [...pages].sort((a, b) => a - b).map((page) => ({ key: `${sourceId}|${page}`, sourceId, sourceName, page, quotes: [], evidence: null, main: false })),
	}));
}

/** The documents and pages that this reply's tools returned. */
function readDocuments(message: UIMessage): ReadDocument[] {
	const documents = new Map<string, ReadDocument>();
	const add = (sourceId: string, sourceName: string, page: number) => {
		const document = documents.get(sourceId) ?? { sourceId, sourceName, pages: new Set<number>() };
		document.pages.add(page);
		documents.set(sourceId, document);
	};
	for (const part of message.parts) {
		if ((part.type !== "tool-read_pages" && part.type !== "tool-search_sources") || !("output" in part)) continue;
		const { sourceId, sourceName, pages = [], passages = [] } = (part.output ?? {}) as SourceOutput;
		if (sourceId && sourceName) for (const { page } of pages) add(sourceId, sourceName, page);
		for (const passage of passages) add(passage.sourceId, passage.sourceName, passage.page);
	}
	return [...documents.values()];
}

type Mention = { document: ReadDocument; start: number; end: number };

/** Where the text names a document, with or without its extension. A name inside a longer one is not a mention of its own. */
function mentionsOf(documents: ReadDocument[], text: string): Mention[] {
	const names = documents
		.flatMap((document) => {
			const name = plain(document.sourceName);
			return [...new Set([name, name.replace(EXTENSION, "")])].map((spelling) => ({ document, spelling }));
		})
		.filter(({ spelling }) => spelling)
		.sort((a, b) => b.spelling.length - a.spelling.length);
	const found: Mention[] = [];
	for (const { document, spelling } of names) {
		for (let start = text.indexOf(spelling); start !== -1; start = text.indexOf(spelling, start + spelling.length)) {
			const end = start + spelling.length;
			if (!found.some((other) => start < other.end && end > other.start)) found.push({ document, start, end });
		}
	}
	return found.sort((a, b) => a.start - b.start);
}

/** The document a page belongs to: the one right after it ("page 2 of Handbook.pdf"), else the last one named before it. */
function documentOf(match: RegExpExecArray, text: string, mentions: Mention[]) {
	const end = match.index + match[0].length;
	const next = mentions.find((mention) => mention.start >= end);
	if (next && /^\s*(?:of|in|from)\s+(?:the\s+)?["'(]*$/.test(text.slice(end, next.start))) return next.document;
	return mentions.findLast((mention) => mention.end <= match.index)?.document;
}

/** The pages a reference covers, of those that were read. */
function pagesIn(reference: string, read: Set<number>) {
	const ranges = reference.split(/\s*(?:,|&|and)\s*/).map((range) => range.split(/\s*[-–—]\s*/).map(Number));
	return [...read].filter((page) => ranges.some(([from, to = from]) => page >= from! && page <= to!));
}

/** One spelling for what a model writes in more than one: curly quotes, bold marks, letter case. */
function plain(text: string) {
	return text
		.replace(/[‘’]/g, "'")
		.replace(/[“”]/g, '"')
		.replace(/[*`\\]/g, "")
		.toLowerCase();
}
