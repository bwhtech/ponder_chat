import { describeRule, scheduleState, type ScheduleRunStatus, type ScheduleState, type ScheduleView } from "../../shared/schedules";
import { clockTime, fromNow, fullDate, when } from "../dates";
import { credits, plural } from "../numbers";

/** What the list and the page show of a schedule's state: a badge and its words. */
export const STATE_BADGES: Record<ScheduleState, { label: string; theme: "green" | "gray" | "amber" }> = {
	active: { label: "Active", theme: "green" },
	paused: { label: "Paused", theme: "gray" },
	"needs-approval": { label: "Needs approval", theme: "amber" },
	done: { label: "Done", theme: "gray" },
};

export const badgeOf = (schedule: ScheduleView) => STATE_BADGES[scheduleState(schedule)];

/** A run's status, as its badge in the history shows it. */
export const RUN_BADGES: Record<ScheduleRunStatus, { label: string; theme: "green" | "gray" | "amber" | "red" | "blue" }> = {
	claimed: { label: "Starting", theme: "blue" },
	started: { label: "Running", theme: "blue" },
	done: { label: "Done", theme: "green" },
	failed: { label: "Failed", theme: "red" },
	needs_approval: { label: "Needs approval", theme: "amber" },
	skipped_credits: { label: "Skipped", theme: "gray" },
	skipped_busy: { label: "Skipped", theme: "gray" },
	missed: { label: "Missed", theme: "gray" },
};

/** "Last run 3 hours ago: Failed", or "Never run". */
export function lastRunText(schedule: Pick<ScheduleView, "lastRunAt" | "lastRunStatus">) {
	if (!schedule.lastRunAt) return "Never run";
	const status = schedule.lastRunStatus && RUN_BADGES[schedule.lastRunStatus].label;
	return status ? `Last run ${when(schedule.lastRunAt)}: ${status}` : `Last run ${when(schedule.lastRunAt)}`;
}

/** "12 runs · 4.2 credits, last 30 days", or none before its first run. */
export function rollupText(schedule: Pick<ScheduleView, "stats">) {
	const { runCount, totalCredits } = schedule.stats;
	return runCount ? `${plural(runCount, "run")} · ${credits(totalCredits)} credits, last 30 days` : "";
}

/** "Next run in 3 hours · 7 Dec 2026, 7:00 PM", in this browser's time. */
export function nextRunText(schedule: ScheduleView) {
	if (!schedule.nextRunAt) return schedule.enabled ? "No next run" : "No next run while paused";
	return `Next run ${fromNow(schedule.nextRunAt)} · ${fullDate(schedule.nextRunAt)}, ${clockTime(schedule.nextRunAt)}`;
}

/** "Every day at 7:00 PM · Asia/Kolkata". */
export const cadenceText = (schedule: Pick<ScheduleView, "rule" | "timezone">) => `${describeRule(schedule.rule)} · ${schedule.timezone.replaceAll("_", " ")}`;

/** Tomorrow's date here, "2026-12-07": a new one-time schedule's default day. */
export function tomorrow() {
	const day = new Date();
	day.setDate(day.getDate() + 1);
	return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}
