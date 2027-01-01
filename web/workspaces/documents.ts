import type { ViewedFile } from "frappe-ui-ai-elements";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import { ApiError, client, unwrap } from "../api";
import { features, overDocumentLimit } from "../features";
import { isRecord } from "../json";
import { count } from "../numbers";
import type { DocumentPagesRequest } from "../side-panel/panel";

/**
 * A workspace's documents (server/workspaces/documents/): the list comes with the workspace
 * (store.ts, fetchWorkspace), and everyone who can ask opens each file in the side viewer;
 * people who can edit it upload, delete, read the log and ask for "Try again". RAG Max reads
 * and indexes each document; the server copies what it reports into the list.
 */
export type DocumentStatus = "reading" | "ready" | "failed";
/** How far an Indexing document is (server/workspaces/documents/store.ts, progressOf): a share from 0 to 1, and what is done now, in words. */
export type DocumentProgress = { fraction: number; stage: string | null };
export type WorkspaceDocument = {
	id: string;
	name: string;
	mediaType: string;
	size: number;
	status: DocumentStatus;
	error: string | null;
	createdAt: string;
	/** Its pages, once they are counted. */
	pages: number | null;
	/** Null unless it is Indexing and there is something to count. */
	progress: DocumentProgress | null;
};

export type LogStep = "uploaded" | "reindexed" | "ready" | "failed";
/** One step of a document's log: numbers and errors, never document text. */
export type LogEntry = { generation: number; step: LogStep; at: string; detail: Record<string, string | number | boolean | null>; costUsd: number | null };
export type DocumentLog = { document: WorkspaceDocument; steps: LogEntry[] };

/** The file picker's types: the server decides, and says why it refuses one. */
export const ACCEPTED_DOCUMENTS = Object.entries(DOCUMENT_TYPES)
	.map(([extension, mediaType]) => `${mediaType},.${extension}`)
	.join(",");

const param = (workspaceId: string, documentId?: string) => ({ id: encodeURIComponent(workspaceId), doc: encodeURIComponent(documentId ?? "") });

/**
 * Sends one file. A form, not the typed client: the route reads the form itself. A file over
 * the limit is refused here, in the server's words, so it is not sent for nothing. A file the
 * workspace already has is no failure: the answer is "duplicate".
 */
export async function uploadDocument(workspaceId: string, file: File): Promise<WorkspaceDocument | "duplicate"> {
	if (await overDocumentLimit(file)) throw new ApiError(`“${file.name}” is larger than ${features.value.maxDocumentMb} MB.`, 413);
	const body = new FormData();
	body.append("file", file);
	const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/documents`, { method: "POST", body });
	const answer: unknown = await response.json().catch(() => ({}));
	if (response.ok && isRecord(answer) && isWorkspaceDocument(answer.document)) return answer.document;
	if (isRecord(answer) && answer.reason === "duplicate") return "duplicate";
	const error = isRecord(answer) && typeof answer.error === "string" ? answer.error : undefined;
	throw new ApiError(error ?? `“${file.name}” could not be uploaded.`, response.status);
}

export async function deleteDocument(workspaceId: string, documentId: string) {
	await unwrap(client.api.workspaces[":id"].documents[":doc"].$delete({ param: param(workspaceId, documentId) }), "The document could not be deleted.");
}

export async function retryDocument(workspaceId: string, documentId: string): Promise<WorkspaceDocument> {
	return (await unwrap(client.api.workspaces[":id"].documents[":doc"].retry.$post({ param: param(workspaceId, documentId) }), "The document could not be read again.")).document;
}

export async function fetchDocumentLog(workspaceId: string, documentId: string): Promise<DocumentLog> {
	return unwrap(client.api.workspaces[":id"].documents[":doc"].log.$get({ param: param(workspaceId, documentId) }), "The details could not load.");
}

/** The uploaded file, as the side viewer opens it, for everyone who can ask. */
export function documentFile(workspaceId: string, document: WorkspaceDocument): ViewedFile {
	const { id, doc } = param(workspaceId, document.id);
	return { name: document.name, mediaType: document.mediaType, url: `/api/workspaces/${id}/documents/${doc}/file` };
}

/** A rendered page image of a workspace document (Word, Excel), for the side viewer. */
export function documentPageImage(workspaceId: string, documentId: string, page: number) {
	const { id, doc } = param(workspaceId, documentId);
	return `/api/workspaces/${id}/documents/${doc}/pages/${page}/image`;
}

/** Request for the side-panel multi-page viewer when a Word or Excel source is Ready with rendered pages; null otherwise. */
export function documentPagesRequest(workspaceId: string, document: WorkspaceDocument): DocumentPagesRequest | null {
	const isOffice = document.mediaType === DOCUMENT_TYPES.docx || document.mediaType === DOCUMENT_TYPES.xlsx || /\.(docx|xlsx)$/i.test(document.name);
	if (!isOffice || document.status !== "ready" || !document.pages || document.pages < 1) return null;
	return {
		workspaceId,
		documentId: document.id,
		name: document.name,
		mediaType: document.mediaType,
		pages: document.pages,
		downloadUrl: documentFile(workspaceId, document).url,
	};
}

/** The picture of a page that an answer cites (server/workspaces/routes.ts): for everyone who can ask. */
export function sourcePageImage(workspaceId: string, sourceId: string, page: number) {
	return `/api/workspaces/${encodeURIComponent(workspaceId)}/sources/${encodeURIComponent(sourceId)}/pages/${page}/image`;
}

/** Why that picture did not load, in words. An `<img>` error has no status, so this asks the route again. */
export async function sourcePageError(workspaceId: string, sourceId: string, page: number) {
	try {
		await unwrap(
			client.api.workspaces[":id"].sources[":source"].pages[":page"].image.$get({
				param: { id: encodeURIComponent(workspaceId), source: encodeURIComponent(sourceId), page: String(page) },
			}),
			"This page can't be shown.",
		);
	} catch (error) {
		if (error instanceof ApiError) return error.status === 404 ? "This page can't be shown. The document may have been removed." : error.message;
	}
	return "This page can't be shown.";
}

/** Where a quote stands on that page: rectangles, as shares of the page's width and height. None when it is not found there. */
export async function fetchQuoteMarks(workspaceId: string, sourceId: string, page: number, quote: string): Promise<{ x: number; y: number; w: number; h: number }[]> {
	if (!quote.trim()) return [];
	const answer = await unwrap(
		client.api.workspaces[":id"].sources[":source"].pages[":page"].highlight.$get({
			param: { id: encodeURIComponent(workspaceId), source: encodeURIComponent(sourceId), page: String(page) },
			query: { quote },
		}),
		"The quote could not be found on the page.",
	);
	return "highlight" in answer ? answer.highlight : [];
}

/** A file's size, such as "820 bytes", "14 KB" or "1.2 MB". */
export function fileSize(bytes: number) {
	if (bytes < 1024) return `${count(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
	if (bytes < 1024 * 1024) return `${count(Math.round(bytes / 1024))} KB`;
	return `${count(Math.round((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

export const STATUS_LABELS: Record<DocumentStatus, string> = { reading: "Indexing…", ready: "Ready", failed: "Failed" };

const STATUS_RANK: Record<DocumentStatus, number> = { failed: 0, reading: 1, ready: 2 };

/** Keeps failed and indexing documents at the top so progressive disclosure never hides them. */
export function sortDocumentsForDisplay(documents: readonly WorkspaceDocument[]) {
	return [...documents].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
}

/** How far an Indexing document is, in a few words: "45%". None when there is nothing to count. */
export function progressText(progress: DocumentProgress | null) {
	const percent = progressPercent(progress);
	return percent === null ? null : `${count(Math.floor(percent))}%`;
}

/** How far an Indexing document is, from 0 to 100, for a progress bar; null when there is nothing to count. */
export function progressPercent(progress: DocumentProgress | null) {
	if (!progress || !Number.isFinite(progress.fraction)) return null;
	return Math.min(100, Math.max(0, progress.fraction * 100));
}

/** A status in words, with an Indexing document's progress: "Indexing… 45%", "Indexing…", "Ready". */
export function statusLabel(document: Pick<WorkspaceDocument, "status" | "progress">) {
	const progress = document.status === "reading" ? progressText(document.progress) : null;
	return progress ? `${STATUS_LABELS.reading} ${progress}` : STATUS_LABELS[document.status];
}

/** Why a document failed, in a few words, for its row: "2.3 MB · Could not read it". Details give the cause (failureCause). */
export function failureReason(_error: string | null) {
	return "Could not read it";
}

/** A failure's cause, in the server's words, which are written for a person: the line under the failed step in Details. */
export function failureCause(error: string | null) {
	return error?.trim() || null;
}

/** The icon of a document's type. */
export function documentIcon(document: Pick<WorkspaceDocument, "mediaType">) {
	if (document.mediaType === DOCUMENT_TYPES.pdf || document.mediaType === DOCUMENT_TYPES.docx) return "lucide-file-text";
	if (document.mediaType === DOCUMENT_TYPES.xlsx || document.mediaType === "text/csv" || document.mediaType === "text/tab-separated-values") return "lucide-file-spreadsheet";
	if (document.mediaType === "application/json") return "lucide-file-json";
	return "lucide-file";
}

const STATUSES = new Set<unknown>(["reading", "ready", "failed"] satisfies DocumentStatus[]);

function isWorkspaceDocument(value: unknown): value is WorkspaceDocument {
	return (
		isRecord(value) &&
		[value.id, value.name, value.mediaType, value.createdAt].every((field) => typeof field === "string") &&
		typeof value.size === "number" &&
		STATUSES.has(value.status) &&
		(value.error === null || typeof value.error === "string") &&
		(value.pages === null || typeof value.pages === "number") &&
		(value.progress === null || isProgress(value.progress))
	);
}

function isProgress(value: unknown): value is DocumentProgress {
	return isRecord(value) && typeof value.fraction === "number" && (value.stage === null || typeof value.stage === "string");
}
