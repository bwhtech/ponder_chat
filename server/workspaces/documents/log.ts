import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

/**
 * The log of a document: one row for each thing that happened to it, with numbers, model
 * names and error messages, never a page's or a passage's text. Rows are only added. A
 * row's id names its document, its reading (generation) and its step, so a step that runs
 * again writes no second row.
 *
 * RAG Max reads and indexes the document, so the log holds what Ponder sees of that: the
 * upload, each "Try again", and how each reading ended. The last row of a reading (`ready`,
 * `failed`) shows what RAG Max's model calls for the document have cost so far, read from
 * `runs` when the log is read, so the two never disagree.
 */
export type LogStep = "uploaded" | "reindexed" | "ready" | "failed";

/** Numbers and short labels only: never document text. */
export type LogDetail = Record<string, string | number | boolean | null>;

export type LogRow = {
	documentId: string;
	workspaceId: string;
	generation: number;
	step: LogStep;
	detail: LogDetail;
};

/** One step as the Details view and the admin page read it. */
export type LogEntry = {
	generation: number;
	step: LogStep;
	at: string;
	detail: LogDetail;
	/** From `runs`, for `ready` and `failed`: the document's model calls so far. Null when none cost anything (yet). */
	costUsd: number | null;
};

const EntryRow = Schema.Struct({
	generation: Schema.Number,
	// A database from before RAG Max holds the steps of Ponder's own reader too; they are read as they are.
	step: Schema.String,
	detail: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])),
	created_at: Schema.Date,
});
const CostRow = Schema.Struct({ cost_usd: Schema.NullOr(Schema.Number) });

/**
 * The `runs` rows of a document's reading: their ids are `<function>:<document>[:...]`
 * (Documents.ts, and Ponder's own reader before it). The expression index of tables.ts
 * finds them, also after the document is deleted.
 */
export const DOCUMENT_RUNS = "r.function_id in ('workspace-index', 'workspace-pdf') and split_part(r.id, ':', 2)";
const SHOWN: ReadonlyArray<string> = ["uploaded", "reindexed", "ready", "failed"] satisfies LogStep[];

export type IndexLog = {
	readonly write: (row: LogRow) => Effect.Effect<void, SqlError>;
	readonly read: (documentId: string) => Effect.Effect<LogEntry[], SqlError>;
};

export function indexLog(sql: PgClient.PgClient): IndexLog {
	const write = (row: LogRow) => sql`
		insert into workspace_document_log (id, document_id, workspace_id, generation, step, detail)
		values (${[row.documentId, row.generation, row.step].join(":")}, ${row.documentId}, ${row.workspaceId}, ${row.generation}, ${row.step}, ${sql.json(row.detail)})
		on conflict (id) do nothing`.pipe(Effect.asVoid);

	// In the order the rows were written: created_at is clock_timestamp(), not the
	// transaction's start, so rows written in one transaction keep their order too.
	const findEntries = SqlSchema.findAll({
		Request: Schema.String,
		Result: EntryRow,
		execute: (documentId) => sql`
			select generation, step, detail, created_at from workspace_document_log
			where document_id = ${documentId}
			order by created_at, id`,
	});
	const findCost = SqlSchema.findAll({
		Request: Schema.String,
		Result: CostRow,
		execute: (documentId) => sql`select sum(r.cost_usd)::float8 as cost_usd from runs r where ${sql.literal(DOCUMENT_RUNS)} = ${documentId}`,
	});

	const read = (documentId: string) =>
		Effect.all([findEntries(documentId), findCost(documentId)]).pipe(
			Effect.catchTags({ SchemaError: Effect.die }),
			Effect.map(([rows, [cost]]) =>
				rows
					.filter((row) => SHOWN.includes(row.step))
					.map((row): LogEntry => {
						const ended = row.step === "ready" || row.step === "failed";
						return { generation: row.generation, step: row.step as LogStep, at: row.created_at.toISOString(), detail: { ...row.detail }, costUsd: ended && cost?.cost_usd != null ? round(cost.cost_usd) : null };
					}),
			),
		);

	return { write, read };
}

function round(usd: number) {
	return Math.round(usd * 1e6) / 1e6;
}
