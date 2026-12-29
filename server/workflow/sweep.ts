import * as PgClient from "@effect/sql-pg/PgClient";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { SqlError } from "effect/sql/SqlError";
import * as PonderConfig from "../config.ts";
import type * as Mailer from "../email/Mailer.ts";
import { notifySettledRuns } from "../schedules/notify.ts";
import { reportFinishedSchedules } from "../schedules/report.ts";
import { startDueSchedules } from "../schedules/run.ts";
import * as Schedules from "../schedules/Schedules.ts";
import type * as Settings from "../settings/Settings.ts";
import * as ModelCalls from "../telemetry/ModelCalls.ts";
import type * as Threads from "../threads/Threads.ts";
import * as Documents from "../workspaces/documents/Documents.ts";
import { pruneExpiredWorkflowRuns } from "./prune.ts";
import * as Replies from "./replies.ts";

/**
 * Work that waits for no reply, done by the one server that runs the workflow worker
 * (startup.ts), at start-up and then every PONDER_SWEEP_SECONDS. Ten jobs, each in a fiber
 * of its own, so a slow OpenRouter never keeps a thread looking busy:
 * - finish the runs that ended without saving their reply (replies.ts);
 * - get the cost of model calls that were cut short (telemetry/ModelCalls.ts);
 * - bring the workspace documents that RAG Max reads up to date, when nobody has their workspace open (Documents.ts);
 * - delete the bucket objects of deleted documents that a crash or a failure left (Documents.ts);
 * - remove from RAG Max the knowledge bases of deleted workspaces (Documents.ts);
 * - start the schedules that are due (schedules/run.ts);
 * - record how their runs ended, and pause a schedule that keeps failing (schedules/report.ts);
 * - email the owners about their runs, as each schedule asks (schedules/notify.ts);
 * - delete for good the chats in the trash for 30 days (replies.ts);
 * - prune old finished workflow runs and any runs left behind by deleted chats (prune.ts).
 * A job still running when its time comes again is not started twice: the next run waits
 * for it. A failure is logged, and the job runs again at its next time.
 *
 * Runs until it is interrupted: startup.ts forks it, and on SIGTERM interrupts it before
 * the database closes.
 */
export const sweeps = Effect.gen(function* () {
	const { sweepSeconds } = yield* PonderConfig.PonderConfig;
	const jobs: ReadonlyArray<{
		name: string;
		run: Effect.Effect<
			unknown,
			SqlError,
			| Replies.Replies
			| ModelCalls.ModelCalls
			| Documents.Documents
			| Schedules.Schedules
			| Settings.Settings
			| Threads.Threads
			| Mailer.Mailer
			| PonderConfig.PonderConfig
			| PgClient.PgClient
		>;
	}> = [
		{ name: "finish ended runs", run: Replies.Replies.use((replies) => replies.finishEndedRuns) },
		{ name: "get the cost of model calls", run: ModelCalls.ModelCalls.use((calls) => calls.fillCosts) },
		{ name: "read the state of documents from RAG Max", run: Documents.Documents.use((documents) => documents.refreshReading) },
		{ name: "delete the files of deleted documents", run: Documents.Documents.use((documents) => documents.removeLeftObjects) },
		{ name: "remove the knowledge bases of deleted workspaces", run: Documents.Documents.use((documents) => documents.removeLeftKnowledgeBases) },
		{ name: "start due schedules", run: startDueSchedules },
		{ name: "report finished schedules", run: reportFinishedSchedules },
		{ name: "email about schedule runs", run: notifySettledRuns },
		{ name: "delete chats left in the trash", run: Replies.Replies.use((replies) => replies.removeExpired) },
		{ name: "prune old workflow runs", run: pruneExpiredWorkflowRuns() },
	];
	yield* Effect.forEach(
		jobs,
		(job) =>
			job.run.pipe(
				Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logError(`sweep: could not ${job.name}:`, Cause.squash(cause)))),
				Effect.repeat(Schedule.fixed(Duration.seconds(sweepSeconds))),
			),
		{ concurrency: "unbounded", discard: true },
	);
});
