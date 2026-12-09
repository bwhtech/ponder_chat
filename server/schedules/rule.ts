import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isTimeZone, SCHEDULE_NOTIFY, SCHEDULE_WEB_MODES, type ScheduleRule } from "../../shared/schedules.ts";

/**
 * A schedule's rule (shared/schedules.ts), checked, and when it next runs.
 *
 * The rule is wall-clock time in the schedule's IANA zone, never a UTC offset, so 7 PM
 * stays 7 PM across daylight saving time. The next run steps through the calendar in that
 * zone (hours, days or months) and turns each candidate into an instant with
 * DateTime.makeZoned, which decides the two hard cases:
 *
 * - A time in the spring gap (2:30 on the night New York skips 2:00 to 3:00) runs at the
 *   next valid instant: 3:30, the same distance after the gap's start.
 * - A time that happens twice in the autumn runs once, at the first.
 *
 * effect/Cron is not used: it skips the day's run when asked from inside the spring gap,
 * and a monthly day 31 skips the short months instead of running on their last day.
 */

const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Hour = between(0, 23);
const Minute = between(0, 59);

/** "2026-12-08T19:00", a date that exists. */
const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

type Wall = { year: number; month: number; day: number; hour: number; minute: number };

function parseWallTime(text: string): Wall | undefined {
	const match = WALL_TIME.exec(text);
	if (!match) return undefined;
	const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
	if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || hour > 23 || minute > 59) return undefined;
	return { year, month, day, hour, minute };
}

const Once = Schema.Struct({
	freq: Schema.Literal("once"),
	runAt: Schema.String.check(Schema.makeFilter((text: string) => parseWallTime(text) !== undefined || "Pick a date and time.")),
});
/** The last day a repeating rule runs: "2026-12-18", a date that exists. */
const Until = Schema.optionalKey(Schema.String.check(Schema.makeFilter((text: string) => parseWallTime(`${text}T00:00`) !== undefined || "Pick an end date.")));
const Hourly = Schema.Struct({ freq: Schema.Literal("hourly"), minute: Minute, until: Until });
const Daily = Schema.Struct({ freq: Schema.Literal("daily"), hour: Hour, minute: Minute, until: Until });
const Weekly = Schema.Struct({
	freq: Schema.Literal("weekly"),
	byweekday: Schema.mutable(Schema.Array(between(0, 6))).check(Schema.isMinLength(1, { message: "Pick at least one day." })),
	hour: Hour,
	minute: Minute,
	until: Until,
});
const Monthly = Schema.Struct({ freq: Schema.Literal("monthly"), bymonthday: between(1, 31), hour: Hour, minute: Minute, until: Until });

/** A valid rule. */
export const Rule = Schema.Union([Once, Hourly, Daily, Weekly, Monthly]);

// The schema's type is the shared one, so the API and the page agree with it.
const sameRule: (rule: typeof Rule.Type) => ScheduleRule = (rule) => rule;
void sameRule;

/** An IANA zone name ("Asia/Kolkata"), as the person picked it. */
export const TimeZoneName = Schema.String.check(Schema.makeFilter((name: string) => isTimeZone(name) || "Pick a time zone from the list."));

export const Web = Schema.Literals(SCHEDULE_WEB_MODES);
export const Notify = Schema.Literals(SCHEDULE_NOTIFY);

function daysIn(year: number, month: number): number {
	return DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(year, month, 0))).day;
}

/** The wall time `hours`, `days` or `months` from `wall`, with the calendar's own overflow (25:00 is the next day). */
function shifted(wall: Wall, by: { hours?: number; days?: number }): Wall {
	const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(wall.year, wall.month - 1, wall.day + (by.days ?? 0), wall.hour + (by.hours ?? 0), wall.minute)));
	return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}

function weekdayOf(wall: Wall): number {
	return DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(wall.year, wall.month - 1, wall.day))).weekDay;
}

/** The candidates of a rule, in order, from the wall-clock day or hour of `from`. Each kind is bounded: a rule always has one within these. */
function* candidates(rule: ScheduleRule, from: Wall): Generator<Wall> {
	switch (rule.freq) {
		case "once": {
			const wall = parseWallTime(rule.runAt);
			if (wall) yield wall;
			return;
		}
		case "hourly":
			for (let hours = 0; hours <= 48; hours++) yield shifted({ ...from, minute: rule.minute }, { hours });
			return;
		case "daily":
			for (let days = 0; days <= 3; days++) yield shifted({ ...from, hour: rule.hour, minute: rule.minute }, { days });
			return;
		case "weekly":
			for (let days = 0; days <= 9; days++) {
				const wall = shifted({ ...from, hour: rule.hour, minute: rule.minute }, { days });
				if (rule.byweekday.includes(weekdayOf(wall))) yield wall;
			}
			return;
		case "monthly":
			for (let months = 0; months <= 14; months++) {
				const { year, month } = DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(from.year, from.month - 1 + months, 1)));
				yield { year, month, day: Math.min(rule.bymonthday, daysIn(year, month)), hour: rule.hour, minute: rule.minute };
			}
			return;
	}
}

const dateOf = (wall: Wall) => `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;

/**
 * The first run of the rule strictly after `after`, in the zone; none for a one-time rule
 * whose time has passed, a rule past its last day, or a zone this runtime does not know.
 */
export function nextRun(rule: ScheduleRule, timeZone: string, after: DateTime.Utc): Option.Option<DateTime.Utc> {
	const zone = DateTime.zoneMakeNamed(timeZone);
	if (Option.isNone(zone)) return Option.none();
	const local = DateTime.toParts(DateTime.setZone(after, zone.value));
	const from: Wall = { year: local.year, month: local.month, day: local.day, hour: local.hour, minute: local.minute };
	const until = rule.freq === "once" ? undefined : rule.until;
	for (const wall of candidates(rule, from)) {
		if (until !== undefined && dateOf(wall) > until) return Option.none();
		const instant = DateTime.makeZoned(wall, { timeZone: zone.value, adjustForTimeZone: true, disambiguation: "compatible" });
		if (Option.isSome(instant) && DateTime.isGreaterThan(instant.value, after)) return Option.some(DateTime.toUtc(instant.value));
	}
	return Option.none();
}

/** The next run after now (Clock). */
export const nextRunFromNow = Effect.fn("Schedules.nextRunFromNow")(function* (rule: ScheduleRule, timeZone: string) {
	return nextRun(rule, timeZone, yield* DateTime.now);
});
