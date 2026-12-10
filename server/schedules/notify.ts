import type { UIMessage } from "ai";
import * as Cause from "effect/Cause";
import { clockText, MONTH_NAMES } from "../../shared/schedules.ts";
import * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";
import * as PonderConfig from "../config.ts";
import * as Mailer from "../email/Mailer.ts";
import { originOf } from "../hosts.ts";
import { problem } from "../runtime/Database.ts";
import * as Threads from "../threads/Threads.ts";
import { scheduledTurn } from "./report.ts";
import * as Schedules from "./Schedules.ts";

/**
 * The emails about schedules' runs (#109), a job of the sweep (workflow/sweep.ts). It reads
 * the settled runs whose email is not sent yet (Schedules.toNotify): the ones the report
 * settled (report.ts), and the ones that failed to start and paused their schedule (run.ts).
 *
 * The schedule's `notify` decides: every_run emails each one; failures_only skips the
 * finished ones; off emails none. A run that gets no email is marked all the same, so it is
 * not read again.
 *
 * Ponder's privacy stance: an email says the schedule's title, how the run ended, when, and
 * links back into Ponder. Never the prompt or a tool's input; the reply only for a finished
 * run whose schedule asks for it (include_reply_email). Never through Notify.ts, the admins'
 * alerts.
 *
 * Each run is marked before its email goes (Schedules.claimNotice), so two sweeps send one.
 * An email that fails is unmarked and tried again at the next sweep, while the run is
 * recent (Schedules.NOTIFY_WINDOW_MS); after that it is dropped.
 */

/** The most of a reply an email carries; the rest is in the chat. */
export const MAX_REPLY = 20_000;

/** The run's chat (web/threads.ts reads ?t=). */
export const threadUrl = (origin: string, threadId: string) => `${origin}/?t=${encodeURIComponent(threadId)}`;
/** The schedule's page in Settings (web/Shell.vue reads ?settings=schedules&schedule=). */
export const scheduleUrl = (origin: string, scheduleId: string) => `${origin}/?settings=schedules&schedule=${encodeURIComponent(scheduleId)}`;

/** "6 Dec 2026, 7:00 PM (Europe/London)": when the run ended, in the schedule's zone. */
export function formatAt(at: Date, timezone: string) {
	const parts = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone: timezone }).formatToParts(at);
	const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value ?? 0);
	return `${part("day")} ${MONTH_NAMES[part("month") - 1]} ${part("year")}, ${clockText(part("hour") % 24, part("minute"))} (${timezone})`;
}

/** Whether the schedule's setting asks for an email about this run. */
export function wantsEmail(run: Pick<Schedules.RunToNotify, "notify" | "status">) {
	if (run.notify === "off") return false;
	return run.notify === "every_run" || run.status !== "done";
}

/** The text of the run's reply: the text parts of its turn's last assistant message, without reasoning or tools, cut at MAX_REPLY. */
export function replyText(messages: ReadonlyArray<UIMessage>) {
	const last = scheduledTurn(messages).filter((message) => message.role === "assistant").at(-1);
	const text = (last?.parts ?? [])
		.flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
		.filter(Boolean)
		.join("\n\n");
	return text.length > MAX_REPLY ? `${text.slice(0, MAX_REPLY).trimEnd()}…\n\n(The rest is in the chat.)` : text;
}

/** The email about the run. `reply` only goes in when the run finished and its schedule asks for it. */
export function noticeOf(run: Schedules.RunToNotify, origin: string, reply?: string): Mailer.ScheduleNotice {
	const at = formatAt(run.finishedAt, run.timezone);
	if (run.status === "failed") {
		const paused = run.pausedReason !== null;
		return {
			title: run.title,
			status: paused ? "paused" : "failed",
			at,
			url: scheduleUrl(origin, run.scheduleId),
			reason: (paused ? run.pausedReason : run.error) ?? undefined,
		};
	}
	const url = run.threadId ? threadUrl(origin, run.threadId) : scheduleUrl(origin, run.scheduleId);
	const withReply = run.status === "done" && run.includeReplyEmail && reply ? { reply } : {};
	return { title: run.title, status: run.status, at, url, ...withReply };
}

/** The sweep's job: emails each settled run whose schedule asks for it, once. One that fails does not stop the others. */
export const notifySettledRuns: Effect.Effect<void, SqlError, Schedules.Schedules | Threads.Threads | Mailer.Mailer | PonderConfig.PonderConfig> = Effect.gen(function* () {
	const schedules = yield* Schedules.Schedules;
	const threads = yield* Threads.Threads;
	const mailer = yield* Mailer.Mailer;
	const { hosts } = yield* PonderConfig.PonderConfig;
	const origin = originOf(hosts[0] ?? "localhost");
	for (const run of yield* schedules.toNotify) {
		yield* Effect.gen(function* () {
			// No email due: marked, so it is not read again.
			if (!wantsEmail(run) || run.email === null) return void (yield* schedules.claimNotice(run.runId));
			const reply = run.status === "done" && run.includeReplyEmail && run.threadId ? replyText(yield* threads.load(run.threadId)) : undefined;
			// Marked before it goes: a second sweep at once finds it taken.
			if (!(yield* schedules.claimNotice(run.runId))) return;
			yield* mailer.send(Mailer.scheduleRunEmail(run.email, noticeOf(run, origin, reply))).pipe(
				Effect.catchTags({
					EmailNotSent: (error) =>
						Effect.andThen(schedules.releaseNotice(run.runId), Effect.logWarning(`schedules: could not email about run ${run.runId}: ${error.message}`)),
				}),
			);
		}).pipe(
			Effect.catchCause((cause) =>
				Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logError(`schedules: could not email about run ${run.runId}:`, problem(Cause.squash(cause))),
			),
		);
	}
}).pipe(Effect.withSpan("Schedules.notifySettled"));
