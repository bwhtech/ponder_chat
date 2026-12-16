import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";
import { clockText, MONTH_NAMES } from "../../shared/schedules.ts";
import { problem } from "../runtime/Database.ts";
import * as Settings from "../settings/Settings.ts";
import * as Replies from "../workflow/replies.ts";
import * as Schedules from "./Schedules.ts";

/**
 * Starting a schedule's runs: the due ones, from the sweep (workflow/sweep.ts), and Run
 * now, from Settings → Schedules (routes.ts). Both go through startClaim, which starts the
 * claimed run as an unattended reply (Replies.startUnattended) and records how it went:
 *
 * - started: the run has its workflow run; its end is read later (#107);
 * - out of credits: skipped_credits, and the next time runs as usual;
 * - too many replies in flight: skipped_busy, tried once more 5 minutes later;
 * - its workspace, model or account is gone: failed, and the schedule is paused, saying why.
 *
 * The start runs outside the claim's transaction. A crash between the two leaves the run
 * claimed; the next sweeps start it again (Schedules.claimStale), and a chat that has a run
 * already starts nothing new.
 */
export type Outcome = { status: "started"; runId: string; threadId: string } | Schedules.RunEnd;

/** Why Ponder paused a schedule, as Settings shows it. */
export const PAUSED = {
	workspace: "Its workspace was deleted, or you can no longer use it.",
	model: "Its model is no longer available. Pick another model.",
	account: "Your account is disabled.",
} as const;

/**
 * "Morning digest · 6 Dec", in the schedule's zone; an hourly one adds the time, as the app
 * writes times: "… · 6 Dec, 9:00 AM". The month is one of the app's own three letters: Intl's
 * short September is "Sept".
 */
export function threadTitle(claim: Pick<Schedules.Claim, "title" | "scheduledFor" | "timezone" | "rule">) {
	const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone: claim.timezone }).formatToParts(claim.scheduledFor);
	const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value ?? 0);
	const day = `${part("day")} ${MONTH_NAMES[part("month") - 1]}`;
	return claim.rule.freq === "hourly" ? `${claim.title} · ${day}, ${clockText(part("hour") % 24, part("minute"))}` : `${claim.title} · ${day}`;
}

/** Starts the claimed run, and records how it went. Fails only on the database: the run then stays claimed, for claimStale. */
export const startClaim = Effect.fn("Schedules.startClaim")(function* (claim: Schedules.Claim) {
	const schedules = yield* Schedules.Schedules;
	const replies = yield* Replies.Replies;
	const ended = (end: Schedules.RunEnd) => Effect.as(schedules.markEnded(claim.runId, end), end);
	const paused = (cause: keyof typeof PAUSED) =>
		Effect.gen(function* () {
			const reason = PAUSED[cause];
			yield* schedules.autoPause(claim.scheduleId, reason, cause);
			return yield* ended({ status: "failed", error: reason });
		});
	return yield* replies
		.startUnattended({
			threadId: claim.threadId,
			owner: claim.owner,
			title: threadTitle(claim),
			scheduleId: claim.scheduleId,
			prompt: claim.prompt,
			model: claim.model,
			web: claim.web,
			workspaceId: claim.workspaceId,
			messageId: `prompt-${claim.runId}`,
			timezone: claim.timezone,
		})
		.pipe(
			Effect.flatMap(({ runId }) => Effect.as(schedules.markStarted(claim.runId, runId), { status: "started", runId, threadId: claim.threadId } satisfies Outcome)),
			Effect.catchTags({
				OutOfCredits: (error) => ended({ status: "skipped_credits", error: error.message }),
				TooManyReplies: (error) => ended({ status: "skipped_busy", error: error.message }),
				WorkspaceNotFound: () => paused("workspace"),
				ModelUnavailable: () => paused("model"),
				AccountDisabled: () => paused("account"),
				// The chat's id is the run's own: another person's chat with it is a bug, not the schedule's fault.
				ThreadNotYours: (error) => Effect.die(error),
			}),
		);
});

/**
 * The sweep's job: claims the due runs, the ones a crash left claimed, and the busy ones
 * due a retry, then starts each in turn. One that fails to start does not stop the others.
 *
 * While an admin has Schedules off, it claims nothing: the due ones wait, and once turned
 * on again they run if still in their grace, or are recorded missed.
 */
export const startDueSchedules: Effect.Effect<void, SqlError, Schedules.Schedules | Replies.Replies | Settings.Settings> = Effect.gen(function* () {
	if (!(yield* Settings.Settings.use((settings) => settings.get)).schedulesEnabled) return;
	const schedules = yield* Schedules.Schedules;
	// Stale first: a busy run claimed again below is not stale yet.
	const claims = [...(yield* schedules.claimDue), ...(yield* schedules.claimStale), ...(yield* schedules.claimBusyRetries)];
	for (const claim of claims) {
		yield* startClaim(claim).pipe(
			Effect.catchCause((cause) =>
				Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logError(`schedules: could not start run ${claim.runId}:`, problem(Cause.squash(cause))),
			),
		);
	}
}).pipe(Effect.withSpan("Schedules.startDue"));

/** Run now: the person's schedule runs at once, through the same start as the sweep's. Refused while an admin has Schedules off. */
export const runNow = Effect.fn("Schedules.runNow")(function* (scheduleId: string, owner: string) {
	if (!(yield* Settings.Settings.use((settings) => settings.get)).schedulesEnabled) return yield* new Schedules.SchedulesDisabled();
	const schedules = yield* Schedules.Schedules;
	return yield* startClaim(yield* schedules.claimNow(scheduleId, owner));
});
