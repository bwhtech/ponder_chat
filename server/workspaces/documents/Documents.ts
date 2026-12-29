import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type { Rect, Source, Usage } from "@ragmax/client";
import * as ObjectStore from "../../files/ObjectStore.ts";
import * as Rag from "../../rag/Rag.ts";
import { sqlMessage } from "../../runtime/Database.ts";
import * as Settings from "../../settings/Settings.ts";
import { DOCUMENT_TYPES } from "../../../shared/document-types.ts";
import { fileBytes } from "../../../shared/file-size.ts";
import * as Runs from "../../telemetry/Runs.ts";
import * as Workspaces from "../Workspaces.ts";
import { indexLog, type LogEntry } from "./log.ts";
import { documentStore, summaryOf, type DocumentRow, type DocumentSummary } from "./store.ts";

/**
 * A workspace's documents, as its routes use them: upload, delete, the log and "Try
 * again", for people who can edit the workspace. The list is in the workspace's detail
 * (Workspaces.get), and each uploaded file opens (file), for everyone who can ask.
 *
 * RAG Max reads, indexes and searches the documents (rag/Rag.ts): a document is a source
 * in the workspace's knowledge base there. Ponder keeps the row, the uploaded file and who
 * added it, and copies what RAG Max reports of the reading into the row (refresh), so the
 * workspace page reads only Ponder's database.
 *
 * A document is always read with its workspace's id, after the workspace's access check:
 * one that is not in this workspace is not found.
 */
export type { DocumentSummary } from "./store.ts";

const READABLE_TYPES = new Set(Object.values(DOCUMENT_TYPES));
/** What a document of another type says, once RAG Max reads the documents. */
const NOT_READABLE = "Only PDF, Word and Excel documents can be read now. Upload this document as one of them.";

/** The file can't be a document. The reason only: the answer names the file (refusalText). */
export class DocumentRefused extends Schema.TaggedError<DocumentRefused>()("DocumentRefused", {
	reason: Schema.Literals(["too-large", "unreadable", "duplicate", "not-set-up"]),
	/** The upload limit a "too-large" file went over. */
	maxDocumentMb: Schema.optional(Schema.Number),
	/** Why RAG Max could not open an "unreadable" file, in its words for a person. */
	explanation: Schema.optional(Schema.String),
}) {
	override get message() {
		return `The document was refused: ${this.reason}.`;
	}
}

export class DocumentNotFound extends Schema.TaggedError<DocumentNotFound>()("DocumentNotFound", {
	documentId: Schema.String,
}) {
	override get message() {
		return "This document was not found.";
	}
}

/** "Try again" is for a document that failed. */
export class DocumentNotFailed extends Schema.TaggedError<DocumentNotFailed>()("DocumentNotFailed", {
	documentId: Schema.String,
}) {
	override get message() {
		return "Only a document that failed can be read again.";
	}
}

/** Why the file can't be used, in plain words, for the person who uploaded it. */
export function refusalText(name: string, { reason, maxDocumentMb, explanation }: DocumentRefused) {
	if (reason === "too-large") return `“${name}” is larger than ${maxDocumentMb} MB.`;
	if (reason === "duplicate") return `“${name}” is already in this workspace.`;
	if (reason === "not-set-up") return "Reading documents isn't set up. Ask an admin.";
	return explanation ?? `“${name}” can't be read. Upload a PDF, Word (.docx) or Excel (.xlsx) file.`;
}

export type DocumentLog = { document: DocumentSummary; steps: LogEntry[] };
export type DocumentFile = { name: string; mediaType: string; data: Buffer };
/** A page of a document as a picture, and where a quote stands on it (shares of the page's width and height). */
export type DocumentPage = { image: Uint8Array; mediaType: string; highlight: Rect[] };

type AccessErrors = Workspaces.WorkspaceNotFound | Workspaces.WorkspaceRefused | SqlError;

export class Documents extends Context.Service<
	Documents,
	{
		/** Document summaries for a workspace, oldest first (caller verifies access first). */
		readonly list: (workspaceId: string) => Effect.Effect<DocumentSummary[], SqlError>;
		readonly upload: (
			actor: Workspaces.Actor,
			workspaceId: string,
			file: File,
		) => Effect.Effect<DocumentSummary, AccessErrors | DocumentRefused | ObjectStore.ObjectStoreError | Rag.RagFailed>;
		readonly remove: (actor: Workspaces.Actor, workspaceId: string, documentId: string) => Effect.Effect<void, AccessErrors | DocumentNotFound | Rag.RagFailed>;
		readonly log: (actor: Workspaces.Actor, workspaceId: string, documentId: string) => Effect.Effect<DocumentLog, AccessErrors | DocumentNotFound>;
		readonly retry: (actor: Workspaces.Actor, workspaceId: string, documentId: string) => Effect.Effect<DocumentSummary, AccessErrors | DocumentNotFound | DocumentNotFailed>;
		/** The uploaded file, for the side viewer: anyone who can ask, whatever its status. */
		readonly file: (
			actor: Workspaces.Actor,
			workspaceId: string,
			documentId: string,
		) => Effect.Effect<DocumentFile, AccessErrors | DocumentNotFound | ObjectStore.ObjectStoreError>;
		/** A page as a picture, for a citation: anyone who can ask. The document is named by its source in RAG Max, as a citation names it. */
		readonly page: (
			actor: Workspaces.Actor,
			workspaceId: string,
			sourceId: string,
			page: number,
			quote: string,
		) => Effect.Effect<DocumentPage, AccessErrors | DocumentNotFound | Rag.RagFailed>;
		/** A rendered page of a document, for the side viewer: anyone who can ask. */
		readonly documentPage: (
			actor: Workspaces.Actor,
			workspaceId: string,
			documentId: string,
			page: number,
		) => Effect.Effect<DocumentPage, AccessErrors | DocumentNotFound | Rag.RagFailed>;
		/**
		 * Copies what RAG Max reports of the workspace's Reading documents into their rows: progress, then ready or
		 * failed. The workspace page calls it while it shows one, and the sweep for the others. RAG Max out of reach
		 * leaves the rows as they are.
		 */
		readonly refresh: (workspaceId: string, options?: { readonly force?: boolean }) => Effect.Effect<void, SqlError>;
		/** For the sweep: refresh every workspace that has a Reading document. Gives how many workspaces. */
		readonly refreshReading: Effect.Effect<number, SqlError>;
		/**
		 * For scripts/rag-backfill.ts, once after the move to RAG Max: sends RAG Max every document that it never took.
		 * A PDF is Reading again; a file of a type that RAG Max does not read fails with the reason. Safe to
		 * run again: a document that has a source is left alone.
		 */
		readonly sendUnsent: Effect.Effect<{ sent: number; notPdf: number }, SqlError>;
		/** For the sweep: delete the bucket objects of deleted documents that are still there (a crash, a bucket that failed). Gives how many were tried. */
		readonly removeLeftObjects: Effect.Effect<number, SqlError>;
		/** For the sweep: remove from RAG Max the knowledge bases of deleted workspaces. Gives how many were tried. */
		readonly removeLeftKnowledgeBases: Effect.Effect<number, SqlError>;
	}
>()("ponder/workspaces/Documents") {}

// Short enough to never suppress WorkspacePage's 2s POLL_FIRST_MS or 1s sweeps after a recent refresh;
// concurrent callers are already coalesced by `refreshInFlight`.
const REFRESH_TTL_MS = 500;
const REFRESH_TIMEOUT = "5 seconds";
const PAGE_CACHE_TTL_MS = 60_000;
const PAGE_CACHE_MAX_ENTRIES = 20;

type CachedPage = { readonly page: DocumentPage; readonly until: number };

/** Bounded LRU cache for rendered citation page images and highlights, keyed by (workspace, source, page, quote). */
class PageCache {
	private entries = new Map<string, CachedPage>();

	get(key: string, now: number): DocumentPage | undefined {
		const found = this.entries.get(key);
		if (!found) return undefined;
		if (found.until <= now) {
			this.entries.delete(key);
			return undefined;
		}
		// Refresh LRU recency.
		this.entries.delete(key);
		this.entries.set(key, found);
		return found.page;
	}

	set(key: string, page: DocumentPage, now: number) {
		this.entries.delete(key);
		if (this.entries.size >= PAGE_CACHE_MAX_ENTRIES) {
			const oldest = this.entries.keys().next().value;
			if (oldest !== undefined) this.entries.delete(oldest);
		}
		this.entries.set(key, { page, until: now + PAGE_CACHE_TTL_MS });
	}

	evictSource(workspaceId: string, sourceId: string) {
		const prefix = `${workspaceId}\0${sourceId}\0`;
		for (const key of this.entries.keys()) {
			if (key.startsWith(prefix)) this.entries.delete(key);
		}
	}

	clear() {
		this.entries.clear();
	}
}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const workspaces = yield* Workspaces.Workspaces;
	const rag = yield* Rag.Rag;
	const runs = yield* Runs.Runs;
	const settings = yield* Settings.Settings;
	const scope = yield* Effect.scope;
	const store = documentStore(sql, yield* ObjectStore.ObjectStore);
	const log = indexLog(sql);

	const lastRefreshedAt = new Map<string, number>();
	const refreshInFlight = new Map<string, Fiber.Fiber<void, SqlError>>();
	const pageCache = new PageCache();
	const pageInFlight = new Map<string, Fiber.Fiber<DocumentPage, DocumentNotFound | Rag.RagFailed>>();

	yield* Effect.addFinalizer(() =>
		Effect.sync(() => {
			lastRefreshedAt.clear();
			refreshInFlight.clear();
			pageCache.clear();
			pageInFlight.clear();
		}),
	);

	const pageKey = (workspaceId: string, sourceId: string, pageNumber: number, quote: string) => `${workspaceId}\0${sourceId}\0${pageNumber}\0${quote}`;

	/** The document, in a workspace the person can edit. */
	const editable = Effect.fnUntraced(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string) {
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const found = yield* store.find(workspaceId, documentId);
		if (Option.isNone(found)) return yield* new DocumentNotFound({ documentId });
		return found.value;
	});

	/**
	 * What RAG Max's model calls for a document have cost so far, as the app's spend for the person who added it:
	 * one row, replaced at each report, so a reading that runs again is never counted twice.
	 */
	const recordUsage = (row: Pick<DocumentRow, "id" | "added_by">, usage: Usage) =>
		usage.calls === 0
			? Effect.void
			: runs.put({
					id: `workspace-index:${row.id}`,
					parentId: null,
					threadId: null,
					user: row.added_by,
					functionId: "workspace-index",
					model: usage.byModel.map((model) => model.model).join(", ") || "rag-max",
					steps: usage.calls,
					inputTokens: usage.promptTokens,
					outputTokens: usage.completionTokens,
					cachedTokens: 0,
					costUsd: usage.usd,
					durationMs: 0,
					toolCalls: [],
					finishReason: "stop",
				});

	/** One Reading document, from its source as RAG Max reports it now. */
	const settleFrom = Effect.fnUntraced(function* (row: DocumentRow, source: Source | undefined) {
		// The source is gone from RAG Max: nothing reads it any more. "Try again" sends the file again.
		if (!source) {
			if (yield* store.settle(row.id, row.generation, "failed", "This document could not be read. Try again.")) {
				yield* log.write({ documentId: row.id, workspaceId: row.workspace_id, generation: row.generation, step: "failed", detail: { reason: "source-missing" } });
			}
			return;
		}
		yield* recordUsage(row, source.usage);
		if (source.status === "ready" || source.status === "failed") {
			const failed = source.status === "failed";
			const error = failed ? (source.error ?? "This document could not be read.") : null;
			if (yield* store.settle(row.id, row.generation, source.status, error)) {
				yield* log.write({
					documentId: row.id,
					workspaceId: row.workspace_id,
					generation: row.generation,
					step: source.status,
					detail: { pages: source.pages, modelCalls: source.usage.calls, ...(failed && { error: error!.slice(0, 300) }) },
				});
			}
			return;
		}
		yield* store.report(row.id, row.generation, { progress: source.progress, stage: source.stage, pages: source.pages });
	});

	const runRefresh = Effect.fnUntraced(function* (workspaceId: string) {
		const reading = yield* store.reading(workspaceId);
		if (reading.length === 0) return;
		const sources = yield* Rag.attempt(() => rag.knowledgeBase(workspaceId).sources.list()).pipe(
			Effect.timeout(REFRESH_TIMEOUT),
			Effect.catchTags({
				RagFailed: (error) => Effect.as(Effect.logWarning(`workspace documents: RAG Max did not list the sources of workspace ${workspaceId}:`, error.message), null),
				TimeoutError: () => Effect.as(Effect.logWarning(`workspace documents: RAG Max timed out listing sources of workspace ${workspaceId}`), null),
			}),
		);
		if (!sources) return;
		const byId = new Map(sources.map((source) => [source.id, source]));
		// A document without a source yet is one whose upload is still sending it (upload, sendAgain).
		const tracked = reading.filter((row) => Boolean(row.source_id));
		yield* Effect.forEach(tracked, (row) => settleFrom(row, byId.get(row.source_id!)), { concurrency: 4, discard: true });
	});

	const refresh = Effect.fn("Documents.refresh")(function* (workspaceId: string, options?: { readonly force?: boolean }) {
		const now = yield* Clock.currentTimeMillis;
		if (!options?.force) {
			const previous = lastRefreshedAt.get(workspaceId);
			if (previous !== undefined && now - previous < REFRESH_TTL_MS) return;
		}
		const running = refreshInFlight.get(workspaceId);
		if (running) return yield* Fiber.join(running);

		lastRefreshedAt.set(workspaceId, now);
		let handle: Fiber.Fiber<void, SqlError> | undefined;
		const work = runRefresh(workspaceId).pipe(
			Effect.ensuring(
				Effect.sync(() => {
					if (handle && refreshInFlight.get(workspaceId) === handle) refreshInFlight.delete(workspaceId);
				}),
			),
		);
		const fiber = yield* Effect.forkIn(work, scope);
		handle = fiber;
		refreshInFlight.set(workspaceId, fiber);
		return yield* Fiber.join(fiber);
	});

	const refreshReading = Effect.gen(function* () {
		const ids = yield* store.readingWorkspaces;
		yield* Effect.forEach(ids, (id) => refresh(id), { concurrency: 4, discard: true });
		return ids.length;
	}).pipe(Effect.withSpan("Documents.refreshReading"));

	/** Removes a source that no document took (a send that met a delete), unless a document has it by now. */
	const dropSource = (workspaceId: string, sourceId: string) =>
		store.bySource(workspaceId, sourceId).pipe(
			Effect.flatMap((other) => (Option.isSome(other) ? Effect.void : Effect.asVoid(Rag.attempt(() => rag.knowledgeBase(workspaceId).sources.remove(sourceId))))),
			Effect.catch((error) => Effect.logWarning(`workspace documents: could not remove a source that no document took, in workspace ${workspaceId}:`, error.message)),
		);

	const upload = Effect.fn("Documents.upload")(function* (actor: Workspaces.Actor, workspaceId: string, file: File) {
		yield* workspaces.check(actor.id, workspaceId, "edit");
		if (!rag.enabled) {
			yield* Effect.logWarning("workspace documents: an upload was refused: RAG_URL and RAG_API_KEY are not set");
			return yield* new DocumentRefused({ reason: "not-set-up" });
		}
		const { maxDocumentMb } = yield* settings.get;
		if (file.size > fileBytes(maxDocumentMb)) return yield* new DocumentRefused({ reason: "too-large", maxDocumentMb });
		const data = new Uint8Array(yield* Effect.promise(() => file.arrayBuffer()));
		const mediaType = documentType(file);
		if (!mediaType || (mediaType === DOCUMENT_TYPES.pdf && !Buffer.from(data.subarray(0, 1024)).includes("%PDF-"))) return yield* new DocumentRefused({ reason: "unreadable" });
		const id = randomUUID();
		const name = file.name.trim().slice(0, 200) || "Document";
		// RAG Max takes the file first: it refuses what it cannot open, and the same file twice is one source there.
		const source = yield* Rag.attempt(() => rag.knowledgeBase(workspaceId).sources.add({ name, bytes: data })).pipe(
			Effect.catchIf(
				(error) => error.code === "invalid",
				(error) => Effect.fail(new DocumentRefused({ reason: "unreadable", explanation: error.message })),
			),
			Effect.tapErrorTag("RagFailed", (error) => Effect.logWarning(`workspace documents: RAG Max did not take a document of workspace ${workspaceId}:`, error.message)),
		);
		if (Option.isSome(yield* store.bySource(workspaceId, source.id))) return yield* new DocumentRefused({ reason: "duplicate" });
		const document = { id, workspaceId, name, mediaType, data, addedBy: actor.id, sourceId: source.id, pages: source.pages };
		// When the row can't be kept, the source goes too, unless another upload of the same file made a row for it meanwhile.
		const drop = dropSource(workspaceId, source.id);
		const key = yield* store.putBytes(document).pipe(Effect.onError(() => drop));
		// Checked again with the workspace locked, so a delete that came meanwhile wins and nothing is added to it.
		yield* sql
			.withTransaction(
				Effect.gen(function* () {
					yield* workspaces.admit(actor.id, workspaceId, "edit");
					yield* store.insert(document, key);
					yield* log.write({ documentId: id, workspaceId, generation: 1, step: "uploaded", detail: { size: data.length, mediaType, pages: source.pages, by: actor.id } });
				}),
			)
			.pipe(Effect.onError(() => Effect.andThen(key ? store.removeObjects([key]) : Effect.void, drop)));
		lastRefreshedAt.delete(workspaceId);
		return summaryOf(Option.getOrThrow(yield* store.find(workspaceId, id)));
	});

	/**
	 * RAG Max first: a document that could still be searched there after Ponder forgot it would answer in chats.
	 * Then the rows, with the workspace locked (Workspaces.admit), so a person removed meanwhile, or a delete,
	 * comes first.
	 */
	const remove = Effect.fn("Documents.remove")(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string) {
		const row = yield* editable(actor, workspaceId, documentId);
		if (row.source_id) {
			const sourceId = row.source_id;
			const { usage } = yield* Rag.attempt(() => rag.knowledgeBase(workspaceId).sources.remove(sourceId)).pipe(
				// Already gone there: the rows go too.
				Effect.catchIf(
					(error) => error.code === "not_found",
					() => Effect.succeed({ usage: null }),
				),
			);
			if (usage) yield* recordUsage(row, usage);
		}
		const { keys, attached } = yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* workspaces.admit(actor.id, workspaceId, "edit");
				// A "Try again" that sent the file again may have given the document a new source meanwhile.
				const now = yield* store.find(workspaceId, row.id);
				const attached = Option.isSome(now) && now.value.source_id && now.value.source_id !== row.source_id ? now.value.source_id : null;
				return { keys: yield* store.removeRows(row), attached };
			}),
		);
		if (row.source_id) pageCache.evictSource(workspaceId, row.source_id);
		if (attached) {
			pageCache.evictSource(workspaceId, attached);
			yield* dropSource(workspaceId, attached);
		}
		lastRefreshedAt.delete(workspaceId);
		// The bytes only once the rows are gone for good.
		yield* store.removeObjects(keys);
	});

	const readLog = Effect.fn("Documents.log")(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string) {
		const row = yield* editable(actor, workspaceId, documentId);
		return { document: summaryOf(row), steps: yield* log.read(row.id) } satisfies DocumentLog;
	});

	const file = Effect.fn("Documents.file")(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string) {
		yield* workspaces.check(actor.id, workspaceId, "ask");
		const row = yield* store.find(workspaceId, documentId);
		if (Option.isNone(row)) return yield* new DocumentNotFound({ documentId });
		const data = yield* store.bytes(row.value);
		if (Option.isNone(data)) return yield* new DocumentNotFound({ documentId });
		return { name: row.value.name, mediaType: row.value.media_type, data: data.value } satisfies DocumentFile;
	});

	const loadPage = Effect.fnUntraced(function* (workspaceId: string, sourceId: string, pageNumber: number, quote: string) {
		const key = pageKey(workspaceId, sourceId, pageNumber, quote);
		const now = yield* Clock.currentTimeMillis;
		const cached = pageCache.get(key, now);
		if (cached) return cached;

		const running = pageInFlight.get(key);
		if (running) return yield* Fiber.join(running);

		let handle: Fiber.Fiber<DocumentPage, DocumentNotFound | Rag.RagFailed> | undefined;
		const work = Rag.attempt(() => rag.knowledgeBase(workspaceId).pageImage(sourceId, pageNumber, { highlight: quote })).pipe(
			Effect.catchIf(
				(error) => error.code === "not_found",
				() => Effect.fail(new DocumentNotFound({ documentId: sourceId })),
			),
			Effect.flatMap((found) =>
				Effect.gen(function* () {
					const settledAt = yield* Clock.currentTimeMillis;
					const result: DocumentPage = { image: found.bytes, mediaType: found.mediaType, highlight: found.highlight };
					pageCache.set(key, result, settledAt);
					// A highlighted fetch returns the same rendered page image bytes: warm the image-only entry too.
					if (quote) pageCache.set(pageKey(workspaceId, sourceId, pageNumber, ""), { image: found.bytes, mediaType: found.mediaType, highlight: [] }, settledAt);
					return result;
				}),
			),
			Effect.ensuring(
				Effect.sync(() => {
					if (handle && pageInFlight.get(key) === handle) pageInFlight.delete(key);
				}),
			),
		);
		const fiber = yield* Effect.forkIn(work, scope);
		handle = fiber;
		pageInFlight.set(key, fiber);
		return yield* Fiber.join(fiber);
	});

	const page = Effect.fn("Documents.page")(function* (actor: Workspaces.Actor, workspaceId: string, sourceId: string, pageNumber: number, quote: string) {
		yield* workspaces.check(actor.id, workspaceId, "ask");
		// Only a source that is a document of this workspace: the id comes from the browser.
		if (Option.isNone(yield* store.bySource(workspaceId, sourceId))) return yield* new DocumentNotFound({ documentId: sourceId });
		return yield* loadPage(workspaceId, sourceId, pageNumber, quote);
	});

	const documentPage = Effect.fn("Documents.documentPage")(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string, pageNumber: number) {
		yield* workspaces.check(actor.id, workspaceId, "ask");
		const found = yield* store.find(workspaceId, documentId);
		if (Option.isNone(found) || !found.value.source_id) return yield* new DocumentNotFound({ documentId });
		return yield* loadPage(workspaceId, found.value.source_id, pageNumber, "");
	});

	/**
	 * Asks RAG Max to read the document again: its source when RAG Max can retry it, else the stored file once more.
	 * Gives the new source when it sent the file: the caller attaches it to the document, or drops it.
	 */
	const sendAgain = Effect.fnUntraced(function* (row: DocumentRow) {
		const kb = rag.knowledgeBase(row.workspace_id);
		const sourceId = row.source_id;
		const retried = sourceId ? yield* Rag.attempt(() => kb.sources.retry(sourceId)).pipe(Effect.option) : Option.none<Source>();
		if (Option.isSome(retried)) return Option.none<Source>();
		const data = yield* store.bytes(row);
		if (Option.isNone(data)) return yield* new DocumentNotFound({ documentId: row.id });
		const bytes = new Uint8Array(data.value);
		return Option.some(yield* Rag.attempt(() => kb.sources.add({ name: row.name, bytes })));
	});

	/** What cannot be sent leaves the document Failed, so "Try again" stays. */
	const notSent = (row: DocumentRow, generation: number, error: { message: string }) =>
		Effect.gen(function* () {
			yield* Effect.logWarning(`workspace documents: could not send document ${row.id} to RAG Max again:`, error.message);
			if (yield* store.settle(row.id, generation, "failed", "This document could not be sent for reading. Try again.")) {
				yield* log.write({ documentId: row.id, workspaceId: row.workspace_id, generation, step: "failed", detail: { reason: "not-sent" } });
			}
		});

	/** For a document that is Reading already and has no source yet (sendUnsent): refresh passes such a row by. */
	const readAgain = (row: DocumentRow, generation: number) =>
		sendAgain(row).pipe(
			Effect.flatMap((added) =>
				Option.isNone(added)
					? Effect.void
					: Effect.flatMap(store.setSource(row.id, added.value.id, added.value.pages), (kept) => (kept ? Effect.void : dropSource(row.workspace_id, added.value.id))),
			),
			Effect.catch((error) => notSent(row, generation, error)),
		);

	const retry = Effect.fn("Documents.retry")(function* (actor: Workspaces.Actor, workspaceId: string, documentId: string) {
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const found = yield* store.find(workspaceId, documentId);
		if (Option.isNone(found)) return yield* new DocumentNotFound({ documentId });
		if (found.value.status !== "failed") return yield* new DocumentNotFailed({ documentId });
		const row = found.value;
		// RAG Max first. Until the document is Reading again, a refresh passes it by, so the "failed" that its source
		// still shows can't end the new reading.
		const sent = yield* Effect.result(sendAgain(row));
		const added = Result.isSuccess(sent) ? sent.success : Option.none<Source>();
		// Then the rows, with the workspace locked, as an upload is: a delete that came meanwhile wins.
		const generation = yield* sql
			.withTransaction(
				Effect.gen(function* () {
					yield* workspaces.admit(actor.id, workspaceId, "edit");
					const restarted = yield* store.restart(row.id);
					if (Option.isNone(restarted)) return restarted;
					if (Option.isSome(added)) yield* store.setSource(row.id, added.value.id, added.value.pages);
					yield* log.write({ documentId, workspaceId, generation: restarted.value, step: "reindexed", detail: { reason: "asked", by: actor.id } });
					return restarted;
				}),
			)
			.pipe(Effect.onError(() => (Option.isSome(added) ? dropSource(workspaceId, added.value.id) : Effect.void)));
		if (Option.isNone(generation)) {
			// Deleted, or another "Try again" came first: a file sent for this one belongs to no document.
			if (Option.isSome(added)) yield* dropSource(workspaceId, added.value.id);
			if (Option.isNone(yield* store.find(workspaceId, row.id))) return yield* new DocumentNotFound({ documentId });
			return yield* new DocumentNotFailed({ documentId });
		}
		if (row.source_id) pageCache.evictSource(workspaceId, row.source_id);
		lastRefreshedAt.delete(workspaceId);
		if (Result.isFailure(sent)) yield* notSent(row, generation.value, sent.failure);
		return summaryOf(Option.getOrThrow(yield* store.find(workspaceId, row.id)));
	});

	const sendUnsent = Effect.gen(function* () {
		const counts = { sent: 0, notPdf: 0 };
		for (const row of yield* store.unsent) {
			// Told already, by an earlier run of this.
			if (!READABLE_TYPES.has(row.media_type) && row.error === NOT_READABLE) {
				counts.notPdf++;
				continue;
			}
			const generation = yield* store.reopen(row.id);
			if (Option.isNone(generation)) continue;
			if (!READABLE_TYPES.has(row.media_type)) {
				yield* store.settle(row.id, generation.value, "failed", NOT_READABLE);
				yield* log.write({
					documentId: row.id,
					workspaceId: row.workspace_id,
					generation: generation.value,
					step: "failed",
					detail: { reason: "not-pdf", mediaType: row.media_type },
				});
				counts.notPdf++;
				continue;
			}
			yield* log.write({ documentId: row.id, workspaceId: row.workspace_id, generation: generation.value, step: "reindexed", detail: { reason: "rag-max" } });
			yield* readAgain(row, generation.value);
			lastRefreshedAt.delete(row.workspace_id);
			counts.sent++;
		}
		return counts;
	}).pipe(Effect.withSpan("Documents.sendUnsent"));

	// A minute: the delete that wrote the key deletes its object right after it commits.
	const removeLeftObjects = store.removeLeftObjects(60).pipe(Effect.withSpan("Documents.removeLeftObjects"));

	const removeLeftKnowledgeBases = Effect.gen(function* () {
		const ids = yield* store.leftKnowledgeBases;
		for (const workspaceId of ids) {
			yield* Rag.attempt(() => rag.knowledgeBase(workspaceId).remove()).pipe(
				Effect.andThen(store.forgetKnowledgeBase(workspaceId)),
				Effect.catchTags({
					RagFailed: (error) => Effect.logWarning(`workspace documents: RAG Max did not remove the knowledge base of deleted workspace ${workspaceId}:`, error.message),
				}),
			);
		}
		return ids.length;
	}).pipe(Effect.withSpan("Documents.removeLeftKnowledgeBases"));

	return Documents.of({
		list: store.list,
		upload,
		remove,
		log: readLog,
		retry,
		file,
		page,
		documentPage,
		refresh,
		refreshReading,
		sendUnsent,
		removeLeftObjects,
		removeLeftKnowledgeBases,
	});
});

export const layer = Layer.effect(Documents, make);

/** The file's type, by its extension or by the type the browser gave; undefined for one that RAG Max does not read. */
function documentType(file: File) {
	const type = file.type.split(";")[0].trim().toLowerCase();
	const name = file.name.toLowerCase();
	return Object.entries(DOCUMENT_TYPES).find(([extension, mediaType]) => type === mediaType || name.endsWith(`.${extension}`))?.[1];
}
