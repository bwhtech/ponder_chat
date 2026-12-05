import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";
import * as SqlSchema from "effect/sql/SqlSchema";
import type * as ObjectStore from "../../files/ObjectStore.ts";
import { sqlMessage } from "../../runtime/Database.ts";

/**
 * The rows of `workspace_documents`, and the bytes of each document: in the bucket when
 * one is set up (files/ObjectStore.ts), else in the row. Access is checked by the callers
 * (Documents.ts, Workspaces.ts); a document is always read with its workspace's id, so an
 * id from another workspace is never found.
 */
export type DocumentStatus = "reading" | "ready" | "failed";

/** How far RAG Max is with a Reading document: a share from 0 to 1, and what it does now, in words. */
export type DocumentProgress = { fraction: number; stage: string | null };

/** A document as the workspace page lists it. */
export type DocumentSummary = {
	id: string;
	name: string;
	mediaType: string;
	size: number;
	status: DocumentStatus;
	/** Why it failed, for the person; null unless failed. */
	error: string | null;
	createdAt: string;
	/** Its pages, once RAG Max counted them. */
	pages: number | null;
	/** Null unless it is Reading and RAG Max reported progress (progressOf). */
	progress: DocumentProgress | null;
};

const StatusSchema = Schema.Literals(["reading", "ready", "failed"]);

const DocumentRow = Schema.Struct({
	id: Schema.String,
	workspace_id: Schema.String,
	name: Schema.String,
	media_type: Schema.String,
	size: Schema.Number,
	object_key: Schema.NullOr(Schema.String),
	status: StatusSchema,
	error: Schema.NullOr(Schema.String),
	generation: Schema.Number,
	added_by: Schema.String,
	created_at: Schema.Date,
	/** The document's source in RAG Max; null until RAG Max took the file. */
	source_id: Schema.NullOr(Schema.String),
	/** When this reading began. */
	reading_since: Schema.Date,
	page_count: Schema.NullOr(Schema.Number),
	progress: Schema.NullOr(Schema.Number),
	stage: Schema.NullOr(Schema.String),
});
export type DocumentRow = typeof DocumentRow.Type;

const BytesRow = Schema.Struct({ data: Schema.NullOr(Schema.Uint8Array) });
const GenerationRow = Schema.Struct({ generation: Schema.Number });
const WorkspaceRow = Schema.Struct({ workspace_id: Schema.String });

/** The columns of a document's row, for a query that names the table `d`. */
export const COLUMNS = "d.id, d.workspace_id, d.name, d.media_type, d.size, d.object_key, d.status, d.error, d.generation, d.added_by, d.created_at, d.source_id, d.reading_since, d.page_count, d.progress, d.stage";

export type NewDocument = { id: string; workspaceId: string; name: string; mediaType: string; data: Uint8Array; addedBy: string; sourceId: string | null; pages: number | null };

/** What RAG Max reported for a document that is still Reading. */
export type Reported = { progress: number; stage: string | null; pages: number | null };

export function documentStore(sql: PgClient.PgClient, objects: ObjectStore.ObjectStore["Service"]): DocumentStore {
	const decoded = <A, E, R>(effect: Effect.Effect<A, E | Schema.SchemaError, R>) => effect.pipe(Effect.catchTags({ SchemaError: Effect.die }));

	const findAll = SqlSchema.findAll({
		Request: Schema.String,
		Result: DocumentRow,
		execute: (workspaceId) => sql`select ${sql.literal(COLUMNS)} from workspace_documents d where workspace_id = ${workspaceId} order by created_at, id`,
	});
	const findOne = SqlSchema.findOneOption({
		Request: Schema.Struct({ workspaceId: Schema.String, documentId: Schema.String }),
		Result: DocumentRow,
		execute: ({ workspaceId, documentId }) => sql`select ${sql.literal(COLUMNS)} from workspace_documents d where id = ${documentId} and workspace_id = ${workspaceId}`,
	});
	const findBySource = SqlSchema.findOneOption({
		Request: Schema.Struct({ workspaceId: Schema.String, sourceId: Schema.String }),
		Result: DocumentRow,
		execute: ({ workspaceId, sourceId }) => sql`select ${sql.literal(COLUMNS)} from workspace_documents d where source_id = ${sourceId} and workspace_id = ${workspaceId}`,
	});
	const findBytes = SqlSchema.findOneOption({ Request: Schema.String, Result: BytesRow, execute: (id) => sql`select data from workspace_documents where id = ${id}` });
	// The rows go, and their keys wait in workspace_object_deletions, in one statement: so a
	// rollback keeps both, and a commit keeps the keys until their objects are deleted.
	const deleteWhere = (where: Statement.Fragment) => sql<{ object_key: string }>`
		with gone as (delete from workspace_documents where ${where} returning object_key)
		insert into workspace_object_deletions (object_key) select object_key from gone where object_key is not null
		on conflict (object_key) do nothing
		returning object_key`;
	const findLeftKeys = SqlSchema.findAll({
		Request: Schema.Number,
		Result: Schema.Struct({ object_key: Schema.String }),
		execute: (seconds) => sql`
			select object_key from workspace_object_deletions
			where added_at < now() - make_interval(secs => ${seconds}) order by added_at limit 100`,
	});
	const restartWhere = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: GenerationRow,
		execute: (documentId) => sql`
			update workspace_documents
			set status = 'reading', error = null, generation = generation + 1, reading_since = now(), progress = null, stage = null
			where id = ${documentId} and status = 'failed'
			returning generation`,
	});
	const findUnsent = SqlSchema.findAll({
		Request: Schema.Void,
		Result: DocumentRow,
		execute: () => sql`select ${sql.literal(COLUMNS)} from workspace_documents d where source_id is null order by created_at, id`,
	});
	const reopenWhere = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: GenerationRow,
		execute: (documentId) => sql`
			update workspace_documents
			set status = 'reading', error = null, generation = generation + 1, reading_since = now(), progress = null, stage = null
			where id = ${documentId} and source_id is null
			returning generation`,
	});
	const findReading = SqlSchema.findAll({
		Request: Schema.String,
		Result: DocumentRow,
		execute: (workspaceId) => sql`select ${sql.literal(COLUMNS)} from workspace_documents d where workspace_id = ${workspaceId} and status = 'reading' order by created_at, id`,
	});
	const findReadingWorkspaces = SqlSchema.findAll({
		Request: Schema.Void,
		Result: WorkspaceRow,
		execute: () => sql`select distinct workspace_id from workspace_documents where status = 'reading'`,
	});
	const findLeftKnowledgeBases = SqlSchema.findAll({
		Request: Schema.Void,
		Result: WorkspaceRow,
		execute: () => sql`select workspace_id from workspace_knowledge_base_deletions order by added_at limit 100`,
	});

	/**
	 * Deletes the objects of rows that are gone (committed), and then their keys. A failure is
	 * logged, never the key: the key stays, and the sweep tries again (removeLeftObjects).
	 */
	const removeObjects = (keys: ReadonlyArray<string>) =>
		Effect.forEach(
			keys,
			(key) =>
				objects.remove(key).pipe(
					Effect.andThen(sql`delete from workspace_object_deletions where object_key = ${key}`),
					Effect.catchTags({
						ObjectStoreError: (error) => Effect.logWarning("workspace documents: could not delete an object:", error.message),
						SqlError: (error) => Effect.logWarning("workspace documents: could not forget a deleted object:", sqlMessage(error)),
					}),
				),
			{ concurrency: 4, discard: true },
		);

	return {
		list: (workspaceId: string) => decoded(findAll(workspaceId)).pipe(Effect.map((rows) => rows.map(summaryOf))),
		rows: (workspaceId: string) => decoded(findAll(workspaceId)),
		find: (workspaceId: string, documentId: string) => decoded(findOne({ workspaceId, documentId })),
		bySource: (workspaceId: string, sourceId: string) => decoded(findBySource({ workspaceId, sourceId })),

		/** Stores the bytes in the bucket, when one is set up, and gives their key. Before the row's transaction: no bucket call holds one open. */
		putBytes: Effect.fnUntraced(function* (document: Pick<NewDocument, "id" | "workspaceId" | "data" | "mediaType">) {
			const key = objects.enabled ? `workspaces/${document.workspaceId}/${document.id}` : null;
			if (key) yield* objects.put(key, document.data, document.mediaType);
			return key;
		}),

		/** The row, with the bytes when there is no bucket key. The caller adds the first log row in the same transaction. */
		insert: (document: NewDocument, key: string | null) =>
			sql`
				insert into workspace_documents (id, workspace_id, name, media_type, size, object_key, data, added_by, source_id, page_count)
				values (${document.id}, ${document.workspaceId}, ${document.name}, ${document.mediaType}, ${document.data.length}, ${key},
					${key ? null : document.data}, ${document.addedBy}, ${document.sourceId}, ${document.pages})`.pipe(Effect.asVoid),

		bytes: Effect.fnUntraced(function* (row: Pick<DocumentRow, "id" | "object_key">) {
			if (row.object_key) return yield* objects.get(row.object_key);
			const found = yield* decoded(findBytes(row.id));
			return Option.flatMap(found, (bytes) => Option.fromNullOr(bytes.data)).pipe(Option.map((data) => Buffer.from(data)));
		}),

		/** "Try again": a failed document is Reading again, with a new generation. None when it is not failed. */
		restart: (documentId: string) => decoded(restartWhere(documentId)).pipe(Effect.map(Option.map((row) => row.generation))),

		/** The documents that RAG Max never took: the ones from before RAG Max read them (Documents.sendUnsent). */
		unsent: decoded(findUnsent(undefined)),
		/** A document that RAG Max never took is Reading again, with a new generation. None when it has a source by now. */
		reopen: (documentId: string) => decoded(reopenWhere(documentId)).pipe(Effect.map(Option.map((row) => row.generation))),

		/** The document's source in RAG Max, once RAG Max took the file. False when the document is gone. */
		setSource: (documentId: string, sourceId: string, pages: number | null) =>
			sql<{ id: string }>`
				update workspace_documents set source_id = ${sourceId}, page_count = coalesce(${pages}, page_count)
				where id = ${documentId} returning id`.pipe(Effect.map((rows) => rows.length > 0)),

		/**
		 * The sources of the workspace's Ready documents: the only ones a chat may search or ask. RAG Max can hold
		 * a source that Ponder no longer knows (an upload cut short, a retry that met a delete), and such a source
		 * must never answer.
		 */
		readySources: (workspaceId: string) =>
			sql<{ source_id: string }>`
				select source_id from workspace_documents
				where workspace_id = ${workspaceId} and status = 'ready' and source_id is not null order by source_id`.pipe(Effect.map((rows) => rows.map((row) => row.source_id))),

		/** What RAG Max reports while it reads the document. Only while this generation is Reading. */
		report: (documentId: string, generation: number, reported: Reported) =>
			sql`
				update workspace_documents set progress = ${reported.progress}, stage = ${reported.stage}, page_count = coalesce(${reported.pages}, page_count)
				where id = ${documentId} and generation = ${generation} and status = 'reading'`.pipe(Effect.asVoid),

		/** The end of a reading, unless "Try again" started a newer one. True when this call settled it. */
		settle: (documentId: string, generation: number, status: Exclude<DocumentStatus, "reading">, error: string | null) =>
			sql<{ id: string }>`
				update workspace_documents set status = ${status}, error = ${error}, progress = null, stage = null
				where id = ${documentId} and generation = ${generation} and status = 'reading' returning id`.pipe(Effect.map((rows) => rows.length > 0)),

		reading: (workspaceId: string) => decoded(findReading(workspaceId)),
		readingWorkspaces: decoded(findReadingWorkspaces(undefined)).pipe(Effect.map((rows) => rows.map((row) => row.workspace_id))),

		/** The document's rows, inside the caller's transaction. Gives the keys of its objects, for removeObjects after it commits. */
		removeRows: (row: Pick<DocumentRow, "id">) => Effect.map(deleteWhere(sql`id = ${row.id}`), (keys) => keys.map((key) => key.object_key)),

		/**
		 * All of a workspace's documents, with their logs, inside the caller's transaction, and
		 * a note that RAG Max still holds the workspace's knowledge base (Documents.ts removes it
		 * after the commit, or the sweep does). Gives the keys of their objects: the caller
		 * deletes them (removeObjects) after it commits, so a rollback never leaves rows whose
		 * files are gone.
		 */
		removeAll: (workspaceId: string) =>
			Effect.gen(function* () {
				yield* sql`insert into workspace_knowledge_base_deletions (workspace_id) values (${workspaceId}) on conflict (workspace_id) do nothing`;
				return (yield* deleteWhere(sql`workspace_id = ${workspaceId}`)).map((key) => key.object_key);
			}),

		removeObjects,

		/** For the sweep: the objects whose deletion a crash or a failure left, older than `seconds`. Gives how many keys it tried. */
		removeLeftObjects: (seconds: number) =>
			Effect.gen(function* () {
				const keys = (yield* decoded(findLeftKeys(seconds))).map((key) => key.object_key);
				yield* removeObjects(keys);
				return keys.length;
			}),

		leftKnowledgeBases: decoded(findLeftKnowledgeBases(undefined)).pipe(Effect.map((rows) => rows.map((row) => row.workspace_id))),
		forgetKnowledgeBase: (workspaceId: string) => sql`delete from workspace_knowledge_base_deletions where workspace_id = ${workspaceId}`.pipe(Effect.asVoid),
	};
}

export type DocumentStore = {
	readonly list: (workspaceId: string) => Effect.Effect<DocumentSummary[], SqlError>;
	readonly rows: (workspaceId: string) => Effect.Effect<ReadonlyArray<DocumentRow>, SqlError>;
	readonly find: (workspaceId: string, documentId: string) => Effect.Effect<Option.Option<DocumentRow>, SqlError>;
	readonly bySource: (workspaceId: string, sourceId: string) => Effect.Effect<Option.Option<DocumentRow>, SqlError>;
	readonly putBytes: (document: Pick<NewDocument, "id" | "workspaceId" | "data" | "mediaType">) => Effect.Effect<string | null, ObjectStore.ObjectStoreError>;
	readonly insert: (document: NewDocument, key: string | null) => Effect.Effect<void, SqlError>;
	readonly bytes: (row: Pick<DocumentRow, "id" | "object_key">) => Effect.Effect<Option.Option<Buffer>, SqlError | ObjectStore.ObjectStoreError>;
	readonly restart: (documentId: string) => Effect.Effect<Option.Option<number>, SqlError>;
	readonly unsent: Effect.Effect<ReadonlyArray<DocumentRow>, SqlError>;
	readonly reopen: (documentId: string) => Effect.Effect<Option.Option<number>, SqlError>;
	readonly setSource: (documentId: string, sourceId: string, pages: number | null) => Effect.Effect<boolean, SqlError>;
	readonly readySources: (workspaceId: string) => Effect.Effect<ReadonlyArray<string>, SqlError>;
	readonly report: (documentId: string, generation: number, reported: Reported) => Effect.Effect<void, SqlError>;
	readonly settle: (documentId: string, generation: number, status: Exclude<DocumentStatus, "reading">, error: string | null) => Effect.Effect<boolean, SqlError>;
	readonly reading: (workspaceId: string) => Effect.Effect<ReadonlyArray<DocumentRow>, SqlError>;
	readonly readingWorkspaces: Effect.Effect<ReadonlyArray<string>, SqlError>;
	readonly removeRows: (row: Pick<DocumentRow, "id">) => Effect.Effect<ReadonlyArray<string>, SqlError>;
	readonly removeAll: (workspaceId: string) => Effect.Effect<ReadonlyArray<string>, SqlError>;
	readonly removeObjects: (keys: ReadonlyArray<string>) => Effect.Effect<void>;
	readonly removeLeftObjects: (seconds: number) => Effect.Effect<number, SqlError>;
	readonly leftKnowledgeBases: Effect.Effect<ReadonlyArray<string>, SqlError>;
	readonly forgetKnowledgeBase: (workspaceId: string) => Effect.Effect<void, SqlError>;
};

export function summaryOf(row: Pick<DocumentRow, "id" | "name" | "media_type" | "size" | "status" | "error" | "created_at" | "page_count" | "progress" | "stage">): DocumentSummary {
	return {
		id: row.id,
		name: row.name,
		mediaType: row.media_type,
		size: row.size,
		status: row.status,
		error: row.error,
		createdAt: row.created_at.toISOString(),
		pages: row.page_count,
		progress: progressOf(row),
	};
}

/** A Reading document's progress, as RAG Max last reported it. Null before its first report, and once it is settled. */
export function progressOf(row: Pick<DocumentRow, "status" | "progress" | "stage">): DocumentProgress | null {
	if (row.status !== "reading" || row.progress === null) return null;
	return { fraction: Math.min(1, Math.max(0, row.progress)), stage: row.stage };
}
