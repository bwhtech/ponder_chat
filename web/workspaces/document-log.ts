import { DOCUMENT_TYPES } from "../../shared/document-types";
import { clockTime } from "../dates";
import { count, money } from "../numbers";
import { fileSize, type LogEntry } from "./documents";

/**
 * A document's log in words. The server keeps numbers and labels only
 * (server/workspaces/documents/log.ts): the upload, each "Try again", and how each reading
 * ended. RAG Max does the reading, so there is one step for its end, with its pages and
 * what its model calls cost. For the admin's log (DocumentLogDialog.vue), stepView turns
 * each step into a title, a line of facts, a time and a cost. For an editor's Details
 * (DocumentDetails.vue, in the side panel), plainSteps tells what happened, and no more.
 */
export type StepView = {
	title: string;
	/** The facts, joined with " · ". */
	facts: string;
	/** A reading that failed, in the server's own words. */
	error: string | null;
	/** The time of day of the step. */
	time: string;
	/** For Ready and Failed: what the document's model calls have cost so far. */
	cost: string | null;
	tone: "plain" | "done" | "failed";
};

type Detail = LogEntry["detail"];

export function stepView(entry: LogEntry): StepView {
	const { detail } = entry;
	const base = { error: null, time: clockTime(entry.at), cost: null, tone: "plain" as const };
	const cost = entry.costUsd === null ? null : `${money(entry.costUsd)} in total`;
	switch (entry.step) {
		case "uploaded":
			return { ...base, title: "Uploaded", facts: join(size(detail.size), typeName(detail.mediaType), plural(detail.pages, "page")) };
		case "reindexed":
			return { ...base, title: "Read again", facts: reindexReason(detail) };
		case "ready":
			return { ...base, title: "Ready", facts: join(plural(detail.pages, "page"), plural(detail.modelCalls, "model call")), cost, tone: "done" };
		case "failed":
			return { ...base, title: "Failed", facts: "", error: text(detail.error) || failureWords(detail.reason), cost, tone: "failed" };
	}
}

/** Why a document was read again: an editor's "Try again", or the move of all documents to RAG Max. */
function reindexReason(detail: Detail) {
	return detail.reason === "rag-max" ? "A new reader took over" : "An editor asked to try again";
}

function failureWords(reason: Detail[string] | undefined) {
	if (reason === "not-sent") return "The document could not be sent for reading.";
	if (reason === "not-pdf") return "Only PDF, Word and Excel documents can be read now. Upload this document as one of them.";
	if (reason === "source-missing") return "The document is no longer held for reading.";
	return "Something went wrong.";
}

function plural(value: Detail[string] | undefined, one: string, many = `${one}s`) {
	if (typeof value !== "number") return null;
	return `${count(value)} ${value === 1 ? one : many}`;
}

function size(value: Detail[string] | undefined) {
	return typeof value === "number" ? fileSize(value) : null;
}

function typeName(mediaType: Detail[string] | undefined) {
	const names: Record<string, string> = {
		[DOCUMENT_TYPES.pdf]: "PDF",
		[DOCUMENT_TYPES.docx]: "Word",
		[DOCUMENT_TYPES.xlsx]: "Excel",
		"text/plain": "Text",
		"text/markdown": "Markdown",
		"text/csv": "CSV",
		"text/tab-separated-values": "TSV",
		"application/json": "JSON",
	};
	return names[text(mediaType)] ?? null;
}

function text(value: Detail[string] | undefined) {
	return value === null || value === undefined ? "" : String(value);
}

function join(...parts: (string | null)[]) {
	return parts.filter(Boolean).join(" · ");
}

/**
 * The same log in plain steps, for the Details of people who edit the workspace: what
 * happened, without times or costs. "Uploaded · PDF, 3 pages", "Read again", "Ready", or
 * "Could not read it" with the reason. The admin's log keeps every detail (stepView).
 */
export type PlainStep = { step: LogEntry["step"]; title: string; facts: string; error: string | null; failed: boolean };

export function plainSteps(entries: LogEntry[]): PlainStep[] {
	return entries.map((entry) => {
		const { detail } = entry;
		const plain = { step: entry.step, facts: "", error: null, failed: false };
		switch (entry.step) {
			case "uploaded":
				return { ...plain, title: "Uploaded", facts: [typeName(detail.mediaType), plural(detail.pages, "page")].filter(Boolean).join(", ") };
			case "reindexed":
				return { ...plain, title: "Read again", facts: reindexReason(detail) };
			case "ready":
				return { ...plain, title: "Ready" };
			case "failed":
				return { ...plain, title: "Could not read it", error: text(detail.error) || failureWords(detail.reason), failed: true };
		}
	});
}

/** When the latest reading ended Ready; null while it runs, or when it failed. */
export function readyAt(entries: LogEntry[]) {
	const latest = Math.max(...entries.map((entry) => entry.generation));
	return entries.find((entry) => entry.generation === latest && entry.step === "ready")?.at ?? null;
}

/** A document's type in a word, such as "PDF"; null for a type it does not know. */
export function typeLabel(mediaType: string) {
	return typeName(mediaType);
}
