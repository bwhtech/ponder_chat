/**
 * Reply feedback (ReplyFeedback.ts) and its /admin aggregation (admin/usage.ts):
 * pure checks run anywhere; database checks run against a real Postgres when
 * TEST_DATABASE_URL is set, in their own rows, and delete them at the end.
 */
import { assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { feedbackByModel } from "../admin/usage.ts";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import * as Runs from "../telemetry/Runs.ts";
import * as ReplyFeedback from "./ReplyFeedback.ts";
import * as Threads from "./Threads.ts";

describe("runIdFromMessage", () => {
	it("extracts the workflow run id from a reply message id", () => {
		assert.strictEqual(ReplyFeedback.runIdFromMessage("msg-run_abc123"), "run_abc123");
		assert.strictEqual(ReplyFeedback.runIdFromMessage("msg-"), null);
		assert.strictEqual(ReplyFeedback.runIdFromMessage("user-1"), null);
	});
});

describe("feedbackByModel", () => {
	it("sums votes, rolls dated ids into display names, and computes down share", () => {
		const summary = feedbackByModel([
			{ model: "anthropic/claude-haiku-5.5", rating: "up", votes: 3 },
			{ model: "anthropic/claude-haiku-5.5-20261001", rating: "down", votes: 1 },
			{ model: "openai/gpt-6-luna", rating: "down", votes: 2 },
			{ model: "openai/gpt-6-luna", rating: "up", votes: 1 },
			{ model: null, rating: "up", votes: 1 },
		]);
		assert.strictEqual(summary.up, 5);
		assert.strictEqual(summary.down, 3);
		assert.deepStrictEqual(summary.byModel, [
			{ model: "GPT-6 Luna", up: 1, down: 2, downRate: 66.7 },
			{ model: "Claude Haiku 5.5", up: 3, down: 1, downRate: 25 },
			{ model: "Unknown", up: 1, down: 0, downRate: 0 },
		]);
	});

	it("returns zeros when there are no votes", () => {
		assert.deepStrictEqual(feedbackByModel([]), { up: 0, down: 0, byModel: [] });
	});
});

const url = process.env.TEST_DATABASE_URL;
const runTag = Math.random().toString(36).slice(2, 10);
const schema = `test_reply_feedback_${runTag}`;
const schemaUrl = url ? `${url}${url.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema},public`)}` : undefined;
const layer = ReplyFeedback.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(Threads.layer, Runs.layer)),
	Layer.provideMerge(Database.layer),
	Layer.provide(PonderConfig.layerFromEnv(schemaUrl ? { DATABASE_URL: schemaUrl } : {})),
);

const owner = `test-fb-${runTag}`;
const other = `test-fb-other-${runTag}`;
const threadId = (name: string) => `fb-${runTag}-${name}`;

const assistantMessage = (id: string, model?: string): UIMessage => ({
	id,
	role: "assistant",
	parts: [{ type: "text", text: "Answer" }],
	...(model ? { metadata: { model } } : {}),
});
const userMessage = (id: string): UIMessage => ({
	id,
	role: "user",
	parts: [{ type: "text", text: "Question" }],
});

describe.skipIf(!url)("ReplyFeedback", () => {
	it.layer(layer, { excludeTestServices: true })((it) => {
		it.effect("migrates twice cleanly", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				const threads = yield* Threads.Threads;
				const runs = yield* Runs.Runs;
				const feedback = yield* ReplyFeedback.ReplyFeedback;
				yield* runs.migrate;
				yield* threads.migrate;
				yield* feedback.migrate;
				yield* feedback.migrate;
			}),
		);

		it.effect("records votes, snapshots run_id/model/workspace, and leaves threads.updated_at untouched", () =>
			Effect.gen(function* () {
				const threads = yield* Threads.Threads;
				const runs = yield* Runs.Runs;
				const feedback = yield* ReplyFeedback.ReplyFeedback;
				const sql = yield* PgClient.PgClient;

				const tid = threadId("a");
				const autoReplyId = `msg-auto-${runTag}`;
				const directReplyId = `msg-direct-${runTag}`;
				yield* threads.save(tid, owner, [
					userMessage(`u-${runTag}`),
					assistantMessage(autoReplyId, "openrouter/auto"),
					assistantMessage(directReplyId, "openai/gpt-5.4"),
				]);
				// Under Auto, `runs` records the actual model OpenRouter picked.
				yield* runs.insert({
					id: `auto-${runTag}:step-1:1`,
					parentId: null,
					threadId: tid,
					user: owner,
					functionId: "chat",
					model: "anthropic/claude-haiku-5.5",
					steps: 1,
					inputTokens: 10,
					outputTokens: 20,
					cachedTokens: 0,
					costUsd: 0.001,
					durationMs: 100,
					toolCalls: [],
					finishReason: "stop",
				});

				const beforeVersion = Option.getOrThrow(yield* threads.version(tid, owner));

				assert.isTrue(yield* feedback.vote(tid, autoReplyId, owner, "up"));
				assert.isTrue(yield* feedback.vote(tid, directReplyId, owner, "down"));
				assert.deepStrictEqual(yield* feedback.forThread(tid, owner), {
					[autoReplyId]: "up",
					[directReplyId]: "down",
				});

				// Voting must not touch threads.updated_at (keeps ThreadCache / ETag intact).
				const afterVersion = Option.getOrThrow(yield* threads.version(tid, owner));
				assert.strictEqual(afterVersion.updatedAt.getTime(), beforeVersion.updatedAt.getTime());

				const rows = yield* sql<{ message_id: string; run_id: string | null; model: string | null; workspace_id: string | null; rating: string }>`
					select message_id, run_id, model, workspace_id, rating
					from reply_feedback where thread_id = ${tid} order by message_id`;
				assert.deepStrictEqual(rows, [
					{ message_id: autoReplyId, run_id: `auto-${runTag}`, model: "anthropic/claude-haiku-5.5", workspace_id: null, rating: "up" },
					{ message_id: directReplyId, run_id: `direct-${runTag}`, model: "openai/gpt-5.4", workspace_id: null, rating: "down" },
				]);
			}),
		);

		it.effect("replaces and clears a vote, and refuses invalid targets or other users", () =>
			Effect.gen(function* () {
				const feedback = yield* ReplyFeedback.ReplyFeedback;
				const tid = threadId("a");
				const autoReplyId = `msg-auto-${runTag}`;
				const directReplyId = `msg-direct-${runTag}`;

				// Switch vote from up to down.
				assert.isTrue(yield* feedback.vote(tid, autoReplyId, owner, "down"));
				assert.strictEqual((yield* feedback.forThread(tid, owner))[autoReplyId], "down");

				// Clear vote; clearing again is idempotent.
				assert.isTrue(yield* feedback.clear(tid, autoReplyId, owner));
				assert.isTrue(yield* feedback.clear(tid, autoReplyId, owner));
				assert.deepStrictEqual(yield* feedback.forThread(tid, owner), { [directReplyId]: "down" });

				// Refuses user messages, missing messages, and other people's threads.
				assert.isFalse(yield* feedback.vote(tid, `u-${runTag}`, owner, "up"));
				assert.isFalse(yield* feedback.vote(tid, "msg-missing", owner, "up"));
				assert.isFalse(yield* feedback.vote(tid, directReplyId, other, "up"));
				assert.isFalse(yield* feedback.clear(tid, directReplyId, other));
				assert.deepStrictEqual(yield* feedback.forThread(tid, other), {});
			}),
		);

		it.effect("deletes votes when their thread is deleted (on delete cascade)", () =>
			Effect.gen(function* () {
				const threads = yield* Threads.Threads;
				const sql = yield* PgClient.PgClient;
				const tid = threadId("a");

				const before = yield* sql<{ count: number }>`select count(*)::int as count from reply_feedback where thread_id = ${tid}`;
				assert.strictEqual(before[0]?.count, 1);

				assert.isTrue(yield* threads.remove(tid, owner));

				const after = yield* sql<{ count: number }>`select count(*)::int as count from reply_feedback where thread_id = ${tid}`;
				assert.strictEqual(after[0]?.count, 0);

				yield* sql.unsafe(`drop schema if exists ${schema} cascade`);
			}),
		);
	});
});
