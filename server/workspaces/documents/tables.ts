import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";

/**
 * The tables of workspace documents. Workspaces.migrate runs this after its own tables, so
 * it is safe to run again on a database that has them. After `runs` (Telemetry.setup): a
 * log row references the model call it records.
 *
 * RAG Max reads, indexes and searches the documents (server/rag/Rag.ts). Ponder keeps one
 * row for each, because Ponder owns who added it, who may use it, and the uploaded file.
 *
 * - `workspace_documents`: one row for each file. The bytes are in the bucket under
 *   `workspaces/<workspace>/<document>`, or in `data` when no bucket is set up. `source_id`
 *   is the document's source in RAG Max, null until RAG Max took the file. `status`,
 *   `progress`, `stage`, `error` and `page_count` are what RAG Max last reported
 *   (Documents.refresh). `generation` counts the times it was read ("Try again"), for the
 *   log. `reading_since` is when this reading began.
 * - `workspace_document_log`: what happened to a document: uploaded, read again, ready,
 *   failed. Rows are only added, and go with their document.
 * - `workspace_object_deletions`: the bucket keys of deleted documents, written in the
 *   transaction that deletes their rows. The objects are deleted after it commits, and a
 *   key stays here until its object is gone, so the sweep deletes what a crash left.
 * - `workspace_knowledge_base_deletions`: the deleted workspaces whose knowledge base RAG
 *   Max still holds, written in the transaction that deletes the workspace. The sweep
 *   removes each knowledge base and then its row here.
 */
export const migrateDocuments = (sql: PgClient.PgClient) =>
	Effect.gen(function* () {
		yield* sql`
			create table if not exists workspace_documents (
				id text primary key,
				workspace_id text not null references workspaces (id) on delete cascade,
				name text not null,
				media_type text not null,
				size integer not null,
				object_key text,
				data bytea,
				status text not null default 'reading' check (status in ('reading', 'ready', 'failed')),
				error text,
				generation integer not null default 1,
				added_by text not null,
				created_at timestamptz not null default now()
			)`;
		// For a database made before they came.
		yield* sql`alter table workspace_documents add column if not exists reading_since timestamptz not null default now()`;
		yield* sql`alter table workspace_documents add column if not exists page_count integer`;
		yield* sql`alter table workspace_documents add column if not exists source_id text`;
		yield* sql`alter table workspace_documents add column if not exists progress double precision`;
		yield* sql`alter table workspace_documents add column if not exists stage text`;
		yield* sql`create index if not exists workspace_documents_workspace on workspace_documents (workspace_id, created_at)`;
		// Widen legacy (reading_since) partial index to (workspace_id, reading_since) so readingWorkspaces is an index-only scan.
		yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* sql`select pg_advisory_xact_lock(hashtext('ponder:workspace-documents:reading-index'))`;
				yield* sql.unsafe(`
					do $$
					declare
						idx regclass := to_regclass(format('%I.workspace_documents_reading', current_schema()));
					begin
						if idx is not null and pg_get_indexdef(idx) not like '%(workspace_id, reading_since)%' then
							drop index workspace_documents_reading;
						end if;
					end $$`);
				yield* sql`create index if not exists workspace_documents_reading on workspace_documents (workspace_id, reading_since) where status = 'reading'`;
			}),
		);
		// One document for each source: the same file added twice to a workspace is refused (Documents.upload).
		yield* sql`create unique index if not exists workspace_documents_source on workspace_documents (workspace_id, source_id) where source_id is not null`;
		yield* sql`
			create table if not exists workspace_document_log (
				id text primary key,
				document_id text not null references workspace_documents (id) on delete cascade,
				workspace_id text not null,
				generation integer not null,
				step text not null,
				detail jsonb not null default '{}',
				run_id text references runs (id),
				created_at timestamptz not null default clock_timestamp()
			)`;
		yield* sql`create index if not exists workspace_document_log_document on workspace_document_log (document_id, created_at)`;
		// A document's model calls in `runs`, by the document id in their run id (log.ts, DOCUMENT_RUNS).
		yield* sql`
			create index if not exists runs_workspace_document on runs (split_part(id, ':', 2))
			where function_id in ('workspace-index', 'workspace-pdf')`;
		yield* sql`
			create table if not exists workspace_object_deletions (
				object_key text primary key,
				added_at timestamptz not null default now()
			)`;
		yield* sql`
			create table if not exists workspace_knowledge_base_deletions (
				workspace_id text primary key,
				added_at timestamptz not null default now()
			)`;
		// What Ponder's own reader and search kept, before RAG Max did that work: the passages, the pages a model
		// read, the read text, and the columns of an indexing run. Under a lock, so two servers that start
		// together do not drop them at once.
		yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* sql`select pg_advisory_xact_lock(hashtext('ponder:workspace-documents:rag-max'))`;
				yield* sql`drop table if exists workspace_passages`;
				yield* sql`drop table if exists workspace_page_reads`;
				yield* sql`alter table workspace_documents drop column if exists text, drop column if exists index_run_id, drop column if exists model_pages`;
			}),
		);
	});
