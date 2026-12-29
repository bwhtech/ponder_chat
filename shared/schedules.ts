/**
 * Schedules (server/schedules/): a person's saved prompt that Ponder runs at a set time or
 * on a cadence. The rule and the words for it, for both the server and the Settings page.
 * The server checks the rule with Effect Schema (server/schedules/rule.ts); this module has
 * only the types and the plain functions.
 */

/** Days are 0 (Sunday) to 6 (Saturday), as JavaScript's getDay. */
export type ScheduleRule =
	/** One time, at a wall-clock time in the schedule's zone: "2026-12-08T19:00". */
	| { freq: "once"; runAt: string }
	| ({ freq: "hourly"; minute: number } & Ends)
	| ({ freq: "daily"; hour: number; minute: number } & Ends)
	| ({ freq: "weekly"; byweekday: number[]; hour: number; minute: number } & Ends)
	/** A day past the month's end runs on its last day (31 runs on 28 or 29 February). */
	| ({ freq: "monthly"; bymonthday: number; hour: number; minute: number } & Ends);

/** The last day a repeating rule runs, in the schedule's zone: "2026-12-18". Left out, it never stops. */
type Ends = { until?: string };

export type ScheduleFreq = ScheduleRule["freq"];

/** What a scheduled run may reach on the web. Deep research is left out: it costs a lot, unattended. */
export const SCHEDULE_WEB_MODES = ["off", "search"] as const;
export type ScheduleWeb = (typeof SCHEDULE_WEB_MODES)[number];

/** When Ponder emails the person about a run. */
export const SCHEDULE_NOTIFY = ["every_run", "failures_only", "off"] as const;
export type ScheduleNotify = (typeof SCHEDULE_NOTIFY)[number];

/** The status of a run, as schedule_runs keeps it. */
export type ScheduleRunStatus = "claimed" | "started" | "done" | "failed" | "needs_approval" | "skipped_credits" | "skipped_busy" | "missed";

/** A schedule as the API answers it (GET /api/schedules and the others). */
export type ScheduleView = {
	id: string;
	title: string;
	prompt: string;
	model: string;
	web: ScheduleWeb;
	workspaceId: string | null;
	rule: ScheduleRule;
	timezone: string;
	notify: ScheduleNotify;
	includeReplyEmail: boolean;
	enabled: boolean;
	/** Why Ponder paused it, when it did; null when the person paused it, or it runs. */
	pausedReason: string | null;
	/** ISO time of the next run; null when paused, or a one-time schedule has run. */
	nextRunAt: string | null;
	lastRunAt: string | null;
	/** The status of its latest run, or null before its first. */
	lastRunStatus: ScheduleRunStatus | null;
	/** Its latest run failed because a connector needs a new sign-in: Settings offers Reconnect. */
	needsReconnect: boolean;
	/** Its runs of the last 30 days. */
	stats: ScheduleStats;
	createdAt: string;
	updatedAt: string;
};

/**
 * A schedule's runs of the last 30 days, from what each run kept when it ended
 * (schedule_runs). Runs that did not start (skipped or missed) are not counted.
 */
export type ScheduleStats = {
	/** The runs that ran: done, failed, or waiting for an approval. */
	runCount: number;
	successCount: number;
	failureCount: number;
	needsApprovalCount: number;
	totalCostUsd: number;
	/** The cost in credits, as Settings → Usage counts them. */
	totalCredits: number;
};

/** One run of a schedule, for its history in Settings → Schedules (GET /api/schedules/:id). */
export type ScheduleRunView = {
	id: string;
	scheduledFor: string;
	/** The chat it opened; null when it opened none (missed, or skipped before its chat was saved), or the chat was deleted. */
	threadId: string | null;
	status: ScheduleRunStatus;
	error: string | null;
	startedAt: string | null;
	finishedAt: string | null;
	durationMs: number | null;
	costUsd: number | null;
	credits: number | null;
	/** It failed because a connector needs a new sign-in. */
	reconnect: boolean;
};

/** What the list shows as the schedule's state. */
export type ScheduleState = "active" | "paused" | "needs-approval" | "done";

export function scheduleState(schedule: Pick<ScheduleView, "enabled" | "rule" | "timezone" | "lastRunAt" | "lastRunStatus">): ScheduleState {
	if (schedule.lastRunStatus === "needs_approval") return "needs-approval";
	if (schedule.enabled) return "active";
	if (schedule.rule.freq === "once" && schedule.lastRunAt) return "done";
	if (schedule.rule.freq !== "once" && schedule.rule.until && schedule.lastRunAt && dateIn(schedule.lastRunAt, schedule.timezone) >= schedule.rule.until) return "done";
	return "paused";
}

/** The date of an instant in the zone: "2026-12-18". */
const dateIn = (instant: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(instant));

const IANA_NAME = /^[A-Z][A-Za-z_-]+(?:\/[A-Z][A-Za-z0-9_+-]+)+$/;
let knownZones: Set<string> | undefined;

/**
 * An IANA time zone that this runtime knows: "Asia/Kolkata", "UTC". ICU's own list
 * (Intl.supportedValuesOf) has only the canonical names, and some of them old
 * ("Asia/Calcutta"), so a newer name that Intl takes is valid too. Offsets ("+05:00") and
 * abbreviations ("EST") are not: they do not follow daylight saving time.
 */
export function isTimeZone(name: string): boolean {
	knownZones ??= new Set(Intl.supportedValuesOf("timeZone"));
	if (name === "UTC" || knownZones.has(name)) return true;
	if (!IANA_NAME.test(name)) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: name });
		return true;
	} catch {
		return false;
	}
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "7:00 PM", "12:05 AM". */
export function clockText(hour: number, minute: number): string {
	const half = hour < 12 ? "AM" : "PM";
	const twelve = hour % 12 === 0 ? 12 : hour % 12;
	return `${twelve}:${String(minute).padStart(2, "0")} ${half}`;
}

/** "1st", "22nd", "31st". */
export function ordinal(day: number): string {
	const tens = day % 100;
	if (tens >= 11 && tens <= 13) return `${day}th`;
	return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

/** Monday first, as people read a week. */
const weekOrder = (day: number) => (day + 6) % 7;

function listText(words: string[]): string {
	if (words.length <= 1) return words.join("");
	return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function daysText(days: number[]): string {
	const unique = [...new Set(days)].sort((a, b) => weekOrder(a) - weekOrder(b));
	if (unique.length === 7) return "Every day";
	if (unique.length === 5 && unique.every((day) => day >= 1 && day <= 5)) return "Every weekday";
	if (unique.length === 2 && unique.includes(0) && unique.includes(6)) return "Every Saturday and Sunday";
	return `Every ${listText(unique.map((day) => DAY_NAMES[day] ?? "?"))}`;
}

/** "8 Dec 2026 at 7:00 PM", from the rule's own wall-clock text. */
function onceText(runAt: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(runAt);
	if (!match) return runAt;
	const [, year, month, day, hour, minute] = match.map(Number);
	return `${day} ${MONTH_NAMES[(month ?? 1) - 1]} ${year} at ${clockText(hour ?? 0, minute ?? 0)}`;
}

/** "18 Dec 2026", from the rule's own date text. */
function dateText(date: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!match) return date;
	const [, year, month, day] = match.map(Number);
	return `${day} ${MONTH_NAMES[(month ?? 1) - 1]} ${year}`;
}

/** The rule in plain English, for the list, the form and the chat's approval card: "Every Monday at 9:00 AM, until 18 Dec 2026". */
export function describeRule(rule: ScheduleRule): string {
	const cadence = repeatText(rule);
	return rule.freq !== "once" && rule.until ? `${cadence}, until ${dateText(rule.until)}` : cadence;
}

function repeatText(rule: ScheduleRule): string {
	switch (rule.freq) {
		case "once":
			return `Once, on ${onceText(rule.runAt)}`;
		case "hourly":
			return rule.minute === 0 ? "Every hour, on the hour" : `Every hour at ${rule.minute} past`;
		case "daily":
			return `Every day at ${clockText(rule.hour, rule.minute)}`;
		case "weekly":
			return `${daysText(rule.byweekday)} at ${clockText(rule.hour, rule.minute)}`;
		case "monthly": {
			const day = rule.bymonthday >= 29 ? `the ${ordinal(rule.bymonthday)} (or the month's last day)` : `the ${ordinal(rule.bymonthday)}`;
			return `Every month on ${day} at ${clockText(rule.hour, rule.minute)}`;
		}
	}
}

/** The chat's schedule tools (server/schedules/tools.ts), by the names the model calls them. */
export const LIST_SCHEDULES = "list_schedules";
export const CREATE_SCHEDULE = "create_schedule";

/**
 * Where a new schedule's zone came from: the model gave it, the person's saved zone
 * (users.timezone), or the app's, for a person who has none saved yet.
 */
export type TimezoneSource = "given" | "saved" | "fallback";

/** What create_schedule would save, as the approval card shows it (POST /api/schedules/preview). */
export type SchedulePreview = { timezone: string; timezoneSource: TimezoneSource; nextRunAt: string | null };

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** An instant as wall-clock time in the schedule's zone: "Mon 7 Dec, 7:00 PM". */
export function zonedRunText(iso: string, timezone: string): string {
	const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(iso));
	const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value ?? 0);
	const [year, month, day] = [part("year"), part("month"), part("day")];
	const weekday = SHORT_DAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
	return `${weekday} ${day} ${MONTH_NAMES[month - 1]}, ${clockText(part("hour") % 24, part("minute"))}`;
}

/** A zone as people read it: "America/New York". */
export const zoneName = (timezone: string) => timezone.replaceAll("_", " ");

/** When a schedule runs and where: "Every Monday at 7:00 PM · Asia/Kolkata". The list, the page and the chat's approval card say it this way. */
export function cadenceText(rule: ScheduleRule, timezone: string): string {
	return `${describeRule(rule)} · ${zoneName(timezone)}`;
}
