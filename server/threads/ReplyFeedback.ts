import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Threads from "./Threads.ts";

/**
 * Thumbs up / thumbs down on assistant replies, kept in its own table (`reply_feedback`)
 * rather than inside `threads.messages`. Voting never changes a thread's saved copy or
 * invalidates its ETag cache (thread-cache.ts), and keeps no chat text: each row links
 * back to the reply's run id (`msg-<runId>`), model and workspace snapshot.
 *
 * Deleting a thread deletes its votes too (`on delete cascade`).
 */
export const RATINGS = ["up", "down"] as const;
export type Rating = (typeof RATINGS)[number];

/** Extracts the workflow run id from a reply's message id (`msg-<runId>`, workflow/reply.ts). */
export function runIdFromMessage(messageId: string): string | null {
	return messageId.startsWith("msg-") && messageId.length > 4 ? messageId.slice(4) : null;
}

const RatingSchema = Schema.Literals(RATINGS);
const FeedbackRow = Schema.Struct({ message_id: Schema.String, rating: RatingSchema });
const ModelRow = Schema.Struct({ model: Schema.String });

export class ReplyFeedback extends Context.Service<
	ReplyFeedback,
	{
		/** Creates the table and its index. Startup runs it after Threads.migrate. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** The person's votes for one thread, keyed by message id. Empty when the thread is not theirs or has none. */
		readonly forThread: (threadId: string, owner: string) => Effect.Effect<Record<string, Rating>, SqlError>;
		/**
		 * Saves or replaces the person's vote on an assistant reply in their thread.
		 * False when the thread is not theirs or does not contain that assistant reply.
		 */
		readonly vote: (threadId: string, messageId: string, owner: string, rating: Rating) => Effect.Effect<boolean, SqlError>;
		/** Removes the person's vote on a reply. False when the thread is not theirs. */
		readonly clear: (threadId: string, messageId: string, owner: string) => Effect.Effect<boolean, SqlError>;
	}
>()("ponder/threads/ReplyFeedback") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const threads = yield* Threads.Threads;

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists reply_feedback (
				thread_id text not null references threads(id) on delete cascade,
				message_id text not null,
				"user" text not null,
				rating text not null check (rating in ('up', 'down')),
				run_id text,
				model text,
				workspace_id text,
				created_at timestamptz not null default now(),
				updated_at timestamptz not null default now(),
				primary key (thread_id, message_id)
			)`;
		// For the /admin overview's Feedback section, which reads votes over the last 7, 14 or 30 days.
		yield* sql`create index if not exists reply_feedback_updated on reply_feedback (updated_at desc)`;
	});

	const findForThread = SqlSchema.findAll({
		Request: Schema.Struct({ threadId: Schema.String, owner: Schema.String }),
		Result: FeedbackRow,
		execute: ({ threadId, owner }) => sql`
			select message_id, rating from reply_feedback
			where thread_id = ${threadId} and "user" = ${owner}`,
	});

	// Under Auto (openrouter/auto), message.metadata.model only names "openrouter/auto", whereas
	// `runs` holds the actual model OpenRouter picked for the reply. Prefer `runs` when present.
	const findRunModel = SqlSchema.findOneOption({
		Request: Schema.Struct({ threadId: Schema.String, prefix: Schema.String }),
		Result: ModelRow,
		execute: ({ threadId, prefix }) => sql`
			select model from runs
			where thread_id = ${threadId} and starts_with(id, ${prefix})
				and finish_reason not in ('started', 'interrupted', 'retried', 'failed')
			order by (function_id = 'chat') desc, created_at desc
			limit 1`,
	});

	const forThread = Effect.fn("ReplyFeedback.forThread")(function* (threadId: string, owner: string) {
		const rows = yield* findForThread({ threadId, owner }).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		const votes: Record<string, Rating> = {};
		for (const row of rows) votes[row.message_id] = row.rating;
		return votes;
	});

	const vote = Effect.fn("ReplyFeedback.vote")(function* (threadId: string, messageId: string, owner: string, rating: Rating) {
		const version = yield* threads.version(threadId, owner);
		if (Option.isNone(version)) return false;
		const messages = yield* threads.load(threadId);
		const reply = messages.find((message) => message.id === messageId && message.role === "assistant");
		if (!reply) return false;

		const runId = runIdFromMessage(messageId);
		const fromRuns = runId
			? yield* findRunModel({ threadId, prefix: `${runId}:` }).pipe(Effect.catchTags({ SchemaError: Effect.die }))
			: Option.none<{ model: string }>();
		const model = Option.match(fromRuns, {
			onSome: (row) => row.model,
			onNone: () => modelFromMessage(reply),
		});

		yield* sql`
			insert into reply_feedback (thread_id, message_id, "user", rating, run_id, model, workspace_id)
			values (${threadId}, ${messageId}, ${owner}, ${rating}, ${runId}, ${model}, ${version.value.workspaceId})
			on conflict (thread_id, message_id) do update
				set rating = excluded.rating, updated_at = now()`;
		return true;
	});

	const clear = Effect.fn("ReplyFeedback.clear")(function* (threadId: string, messageId: string, owner: string) {
		const version = yield* threads.version(threadId, owner);
		if (Option.isNone(version)) return false;
		yield* sql`delete from reply_feedback where thread_id = ${threadId} and message_id = ${messageId} and "user" = ${owner}`;
		return true;
	});

	return ReplyFeedback.of({ migrate, forThread, vote, clear });
});

export const layer = Layer.effect(ReplyFeedback, make);

function modelFromMessage(message: UIMessage): string | null {
	if (!Predicate.isObject(message.metadata) || !("model" in message.metadata)) return null;
	return typeof message.metadata.model === "string" && message.metadata.model.trim() ? message.metadata.model.trim() : null;
}
