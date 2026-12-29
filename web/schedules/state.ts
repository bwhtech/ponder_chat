import { describeRule, scheduleState, zoneName, type ScheduleRunStatus, type ScheduleView } from "../../shared/schedules";
import { brandName } from "../brand";
import { clockTime, fromNow, fullDate, when } from "../dates";

/** A run's status in words, where its row needs them: a run that is done says nothing. */
export const RUN_STATUS: Record<ScheduleRunStatus, { label: string; tone: string }> = {
	claimed: { label: "Starting", tone: "text-ink-gray-6" },
	started: { label: "Running", tone: "text-ink-gray-6" },
	done: { label: "", tone: "text-ink-gray-6" },
	failed: { label: "Failed", tone: "text-ink-red-6" },
	needs_approval: { label: "Waiting for you", tone: "text-ink-amber-6" },
	skipped_credits: { label: "Skipped", tone: "text-ink-gray-6" },
	skipped_busy: { label: "Skipped", tone: "text-ink-gray-6" },
	missed: { label: "Missed", tone: "text-ink-gray-6" },
};

/** "Every day at 7:00 PM", with the zone only when it is not the person's own: "… · Europe/London". */
export function cadenceLine(schedule: Pick<ScheduleView, "rule" | "timezone">, ownZone: string) {
	const cadence = describeRule(schedule.rule);
	return schedule.timezone === ownZone ? cadence : `${cadence} · ${zoneName(schedule.timezone)}`;
}

/**
 * The one line under a schedule's title in the list: when it runs. One that does not run
 * says why first, in amber when it waits for the person; the cadence stays gray.
 */
export function statusLine(schedule: ScheduleView, ownZone: string): { state: string; tone: string; rest: string } {
	const cadence = cadenceLine(schedule, ownZone);
	const state = scheduleState(schedule);
	if (state === "needs-approval") return { state: "Waiting for you", tone: "text-ink-amber-6", rest: cadence };
	if (state === "active") return { state: "", tone: "", rest: cadence };
	if (state === "done") return { state: "", tone: "", rest: schedule.lastRunAt ? `Ran ${when(schedule.lastRunAt)}` : "Done" };
	if (schedule.pausedReason) return { state: `Paused by ${brandName.value}`, tone: "text-ink-amber-6", rest: cadence };
	return { state: "Paused", tone: "text-ink-gray-6", rest: cadence };
}

/** Schedules that run first, by their next run; then the paused ones; then the ones that are done. */
export function inListOrder(schedules: ScheduleView[]) {
	const rank = (schedule: ScheduleView) => ({ "needs-approval": 0, active: 0, paused: 1, done: 2 })[scheduleState(schedule)];
	return [...schedules].sort((a, b) => rank(a) - rank(b) || (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? "") || a.title.localeCompare(b.title));
}

/** "Next run in 3 hours", or nothing for a schedule that has none. */
export const nextRunText = (schedule: Pick<ScheduleView, "nextRunAt">) => (schedule.nextRunAt ? `Next run ${fromNow(schedule.nextRunAt)}` : "");

/** A moment in full, for a tooltip: "7 Dec 2026, 7:00 PM". */
export const fullTime = (iso: string) => `${fullDate(iso)}, ${clockTime(iso)}`;

/** Tomorrow's date here, "2026-12-07": a new one-time schedule's default day. */
export function tomorrow() {
	const day = new Date();
	day.setDate(day.getDate() + 1);
	return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}
