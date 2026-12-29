import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlSchema from "effect/sql/SqlSchema";
import { makeEmbedder, vectorLiteral, type EmbeddingError, type EmbedOptions } from "../openrouter/embeddings.ts";
import type { IndexedMemory, MemoryIndex } from "./types.ts";

/**
 * The search index for memories, in Ponder's own Postgres with pgvector. It holds only
 * text, owner and vectors, and is repaired from `memories` (postgres.ts, `syncIndex`).
 * Search mixes meaning (cosine distance) and words (full text with the 'simple'
 * configuration, so any language works), fused with reciprocal-rank fusion.
 *
 * Memories per person are few, so the person's rows are scanned exactly; no vector index
 * is needed, and the vector width follows the embedding model (PONDER_EMBEDDING_MODEL).
 * Each row keeps the model that made it. A vector of another model is in another space,
 * and may have another width, so search reads only the current model's rows, and
 * `entries` tells the store which rows to embed again.
 *
 * The `embedding` column is never read: the client has no codec for a vector
 * (docs/effect.md, "Database"). Search computes the distance in SQL.
 *
 * Each embedding call is a `memory-embed` row in `runs` (openrouter/embeddings.ts): the
 * app's spend, with the person it was for, and no credits.
 */
const CANDIDATES = 50;
/** Reciprocal-rank fusion's constant: a rank r scores 1 / (K + r). */
const K = 60;

/** How the index can fail: the database, the embeddings, or the OpenRouter key. */
export type IndexError = EmbeddingError;
export type SearchOptions = EmbedOptions;
export type PgvectorIndex = MemoryIndex<IndexError> & {
	readonly search: (owner: string, query: string, limit: number, options?: SearchOptions) => Effect.Effect<string[], IndexError>;
};

const IdRow = Schema.Struct({ id: Schema.String });
const EntryRow = Schema.Struct({ id: Schema.String, text: Schema.String, current: Schema.Boolean });

/** The `runs` row of one embedding call: for the person, or for no one when a repair embeds many people's memories. */
const memoryRun = (owners: ReadonlyArray<string>) => ({
	id: `memory-embed:${randomUUID()}`,
	functionId: "memory-embed" as const,
	user: new Set(owners).size === 1 ? owners[0] : null,
	threadId: null,
});

/** The index, on the services of the environment it is made in. Its table is made on first use. */
export const makePgvectorIndex = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const embedder = yield* makeEmbedder;

	// Once per process; a failed migration is tried again on the next call.
	const migrated = yield* Ref.make(false);
	const migrating = yield* Semaphore.make(1);
	const migrate = migrating.withPermits(1)(
		Effect.gen(function* () {
			if (yield* Ref.get(migrated)) return;
			// In public, whatever the search path: an extension is one per database, so one made in a test's own
			// schema hid its type from every other schema, and went when that schema was dropped.
			yield* sql`create extension if not exists vector schema public`;
			yield* sql`
				create table if not exists memory_vectors (
					id text primary key,
					owner text not null,
					text text not null,
					embedding vector not null
				)`;
			// Rows from before this column have no model: they count as outdated, and are rebuilt.
			yield* sql`alter table memory_vectors add column if not exists model text`;
			yield* sql`create index if not exists memory_vectors_owner on memory_vectors (owner)`;
			yield* sql.unsafe(`alter table memory_vectors add column if not exists search tsvector generated always as (to_tsvector('simple'::regconfig, text)) stored`);
			yield* sql`create index if not exists memory_vectors_search on memory_vectors using gin (search)`;
			yield* Ref.set(migrated, true);
		}),
	);

	const write = Effect.fnUntraced(function* (memories: IndexedMemory[]) {
		const embeddings = yield* embedder.embedMany(
			memories.map((m) => m.text),
			memoryRun(memories.map((m) => m.owner)),
		);
		const rows = memories.map((m, i) => ({ ...m, embedding: vectorLiteral(embeddings[i]), model: embedder.model }));
		if (!Arr.isArrayNonEmpty(rows)) return;
		yield* sql`
			insert into memory_vectors ${sql.insert(rows)}
			on conflict (id) do update set owner = excluded.owner, text = excluded.text, embedding = excluded.embedding, model = excluded.model`;
	});

	const findBest = SqlSchema.findAll({
		Request: Schema.Struct({ owner: Schema.String, model: Schema.String, query: Schema.String, vector: Schema.String, limit: Schema.Number }),
		Result: IdRow,
		execute: ({ owner, model, query, vector, limit }) => sql`
			with scoped as (select id, search, embedding from memory_vectors where owner = ${owner} and model = ${model}),
			by_meaning as (
				select id, row_number() over (order by embedding <=> ${vector}::vector) as rank
				from scoped order by embedding <=> ${vector}::vector limit ${CANDIDATES}
			),
			by_words as (
				select id, row_number() over (order by ts_rank(search, q) desc) as rank
				from scoped, plainto_tsquery('simple', ${query}) q
				where search @@ q
				order by ts_rank(search, q) desc limit ${CANDIDATES}
			)
			select id from (
				select id, 1.0 / (${K} + rank) as score from by_meaning
				union all
				select id, 1.0 / (${K} + rank) from by_words
			) ranked
			group by id order by sum(score) desc limit ${limit}`,
	});
	const findEntries = SqlSchema.findAll({
		Request: Schema.String,
		Result: EntryRow,
		execute: (model) => sql`select id, text, model is not distinct from ${model} as current from memory_vectors`,
	});

	// No spans of their own: they run inside memory.recall, memory.save and the Memory page's calls.
	const index: PgvectorIndex = {
		name: "pgvector",
		upsert: Effect.fnUntraced(function* (memories: IndexedMemory[]) {
			yield* migrate;
			if (memories.length) yield* write(memories);
		}),
		remove: Effect.fnUntraced(function* (ids: string[]) {
			yield* migrate;
			if (ids.length) yield* sql`delete from memory_vectors where id in ${sql.in(ids)}`;
		}),
		search: Effect.fnUntraced(function* (owner: string, query: string, limit: number, options?: SearchOptions) {
			yield* migrate;
			const [embedding] = yield* embedder.embedMany([query], memoryRun([owner]), options);
			const rows = yield* findBest({ owner, model: embedder.model, query, vector: vectorLiteral(embedding), limit }).pipe(Effect.catchTags({ SchemaError: Effect.die }));
			return rows.map((row) => row.id);
		}),
		entries: Effect.gen(function* () {
			yield* migrate;
			return yield* findEntries(embedder.model).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		}),
	};
	return index;
});
