/**
 * The schedule rule (rule.ts): what a valid rule is, and when it next runs, in the
 * schedule's own time zone. The expected instants are worked out by hand from each zone's
 * offsets (America/New_York is UTC-5, or UTC-4 in summer; Europe/London UTC, or UTC+1;
 * Asia/Kolkata UTC+5:30 all year), not computed the way rule.ts does.
 */
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { describeRule, isTimeZone, type ScheduleRule } from "../../shared/schedules.ts";
import { nextRun, nextRunFromNow, Rule, TimeZoneName } from "./rule.ts";

const utc = (iso: string) => DateTime.makeUnsafe(iso);
/** The next run after `after`, as an ISO string, or null for none. */
const next = (rule: ScheduleRule, zone: string, after: string) =>
	Option.match(nextRun(rule, zone, utc(after)), { onNone: () => null, onSome: DateTime.formatIso });
/** The next `count` runs, each strictly after the one before. */
const runs = (rule: ScheduleRule, zone: string, after: string, count: number) => {
	const found: string[] = [];
	let from = after;
	for (let index = 0; index < count; index++) {
		const run = next(rule, zone, from);
		if (!run) break;
		found.push(run);
		from = run;
	}
	return found;
};

const valid = (input: unknown) => Result.isSuccess(Schema.decodeUnknownResult(Rule)(input));

describe("a rule", () => {
	it("takes each of the five kinds", () => {
		assert.isTrue(valid({ freq: "once", runAt: "2026-12-08T19:00" }));
		assert.isTrue(valid({ freq: "hourly", minute: 15 }));
		assert.isTrue(valid({ freq: "daily", hour: 19, minute: 0 }));
		assert.isTrue(valid({ freq: "weekly", byweekday: [1, 5], hour: 9, minute: 30 }));
		assert.isTrue(valid({ freq: "monthly", bymonthday: 31, hour: 9, minute: 0 }));
	});

	it("refuses an empty week, a day or time out of range, a date that does not exist, and a kind it does not know", () => {
		assert.isFalse(valid({ freq: "weekly", byweekday: [], hour: 9, minute: 0 }));
		assert.isFalse(valid({ freq: "weekly", byweekday: [7], hour: 9, minute: 0 }));
		assert.isFalse(valid({ freq: "daily", hour: 24, minute: 0 }));
		assert.isFalse(valid({ freq: "hourly", minute: 60 }));
		assert.isFalse(valid({ freq: "hourly", minute: 1.5 }));
		assert.isFalse(valid({ freq: "monthly", bymonthday: 0, hour: 9, minute: 0 }));
		assert.isFalse(valid({ freq: "monthly", bymonthday: 32, hour: 9, minute: 0 }));
		assert.isFalse(valid({ freq: "once", runAt: "2026-02-30T09:00" }));
		assert.isFalse(valid({ freq: "once", runAt: "tomorrow at 9" }));
		assert.isFalse(valid({ freq: "cron", expression: "0 9 * * *" }));
	});

	it("takes IANA time zones only, not offsets or abbreviations", () => {
		const zone = (name: string) => Result.isSuccess(Schema.decodeUnknownResult(TimeZoneName)(name));
		for (const name of ["America/New_York", "Europe/London", "Asia/Kolkata", "Asia/Calcutta", "UTC"]) assert.isTrue(zone(name), name);
		for (const name of ["+05:30", "EST", "utc", "Mars/Olympus_Mons", ""]) assert.isFalse(zone(name), name);
		assert.isTrue(isTimeZone("Europe/Kyiv"));
	});
});

describe("the next run", () => {
	it("of a one-time schedule is its time, until that has passed", () => {
		const rule: ScheduleRule = { freq: "once", runAt: "2026-12-08T19:00" };
		assert.strictEqual(next(rule, "Asia/Kolkata", "2026-12-01T00:00:00Z"), "2026-12-08T13:30:00.000Z");
		assert.strictEqual(next(rule, "Asia/Kolkata", "2026-12-08T13:30:00Z"), null);
	});

	it("of an hourly schedule is the next hour at its minute", () => {
		assert.deepStrictEqual(runs({ freq: "hourly", minute: 15 }, "Asia/Kolkata", "2026-12-06T10:20:00Z", 3), [
			// Kolkata is half an hour off UTC, so :15 there is :45 in UTC.
			"2026-12-06T10:45:00.000Z",
			"2026-12-06T11:45:00.000Z",
			"2026-12-06T12:45:00.000Z",
		]);
	});

	it("of a daily schedule keeps its wall-clock time across the change to summer time", () => {
		assert.deepStrictEqual(runs({ freq: "daily", hour: 19, minute: 0 }, "America/New_York", "2026-03-07T00:00:00Z", 3), [
			"2026-03-08T00:00:00.000Z",
			"2026-03-08T23:00:00.000Z",
			"2026-03-09T23:00:00.000Z",
		]);
	});

	it("of a weekly schedule is the next of its days", () => {
		// Sunday 6 December 2026, noon in London: next is Monday 9:00, then Friday 9:00, then Monday.
		assert.deepStrictEqual(runs({ freq: "weekly", byweekday: [5, 1], hour: 9, minute: 0 }, "Europe/London", "2026-12-06T12:00:00Z", 3), [
			"2026-12-07T09:00:00.000Z",
			"2026-12-11T09:00:00.000Z",
			"2026-12-14T09:00:00.000Z",
		]);
	});

	it("of a monthly schedule on the 31st runs on the last day of shorter months", () => {
		assert.deepStrictEqual(runs({ freq: "monthly", bymonthday: 31, hour: 9, minute: 0 }, "Asia/Kolkata", "2027-01-01T00:00:00Z", 4), [
			"2027-01-31T03:30:00.000Z",
			"2027-02-28T03:30:00.000Z",
			"2027-03-31T03:30:00.000Z",
			"2027-04-30T03:30:00.000Z",
		]);
		// 2028 is a leap year.
		assert.strictEqual(next({ freq: "monthly", bymonthday: 31, hour: 9, minute: 0 }, "Asia/Kolkata", "2028-02-01T00:00:00Z"), "2028-02-29T03:30:00.000Z");
	});

	it("of a schedule with a last day runs through that day, then never", () => {
		assert.deepStrictEqual(runs({ freq: "daily", hour: 10, minute: 0, until: "2026-12-11" }, "Asia/Kolkata", "2026-12-09T00:00:00Z", 5), [
			"2026-12-09T04:30:00.000Z",
			"2026-12-10T04:30:00.000Z",
			"2026-12-11T04:30:00.000Z",
		]);
	});
});

describe("across daylight saving time", () => {
	// New York springs forward on 8 March 2026: 2:00 EST becomes 3:00 EDT (07:00Z), so 2:30 does not exist.
	it("a time in the spring gap runs at the next valid instant, once", () => {
		const rule: ScheduleRule = { freq: "daily", hour: 2, minute: 30 };
		assert.deepStrictEqual(runs(rule, "America/New_York", "2026-03-07T12:00:00Z", 3), [
			"2026-03-08T07:30:00.000Z",
			"2026-03-09T06:30:00.000Z",
			"2026-03-10T06:30:00.000Z",
		]);
		// From inside the shifted hour, the day's run is still ahead: it is not skipped to tomorrow.
		assert.strictEqual(next(rule, "America/New_York", "2026-03-08T07:15:00Z"), "2026-03-08T07:30:00.000Z");
	});

	// London falls back on 25 October 2026: 2:00 BST becomes 1:00 GMT (01:00Z), so 1:30 happens twice.
	it("a time that happens twice in the autumn runs once, at the first", () => {
		const rule: ScheduleRule = { freq: "daily", hour: 1, minute: 30 };
		assert.deepStrictEqual(runs(rule, "Europe/London", "2026-10-24T12:00:00Z", 2), ["2026-10-25T00:30:00.000Z", "2026-10-26T01:30:00.000Z"]);
	});

	it("an hourly schedule fires once per wall-clock hour as New York falls back", () => {
		// 1 November 2026: 1:00 to 1:59 happens twice (EDT, then EST).
		assert.deepStrictEqual(runs({ freq: "hourly", minute: 30 }, "America/New_York", "2026-11-01T04:00:00Z", 3), [
			"2026-11-01T04:30:00.000Z",
			"2026-11-01T05:30:00.000Z",
			"2026-11-01T07:30:00.000Z",
		]);
	});

	it("an hourly schedule keeps an hour between runs as London springs forward", () => {
		// 29 March 2026: 1:00 GMT becomes 2:00 BST, so 1:15 runs at 2:15 BST, and 2:15 is not run twice.
		assert.deepStrictEqual(runs({ freq: "hourly", minute: 15 }, "Europe/London", "2026-03-29T00:00:00Z", 3), [
			"2026-03-29T00:15:00.000Z",
			"2026-03-29T01:15:00.000Z",
			"2026-03-29T02:15:00.000Z",
		]);
	});

	it("Kolkata has no daylight saving time: 7 PM is 13:30 UTC all year", () => {
		const rule: ScheduleRule = { freq: "daily", hour: 19, minute: 0 };
		assert.strictEqual(next(rule, "Asia/Kolkata", "2026-01-15T00:00:00Z"), "2026-01-15T13:30:00.000Z");
		assert.strictEqual(next(rule, "Asia/Kolkata", "2026-07-15T00:00:00Z"), "2026-07-15T13:30:00.000Z");
	});
});

describe("the next run from now", () => {
	it.effect("reads the clock", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(DateTime.toEpochMillis(utc("2026-12-06T18:59:00Z")));
			const rule: ScheduleRule = { freq: "daily", hour: 19, minute: 0 };
			assert.strictEqual(Option.map(yield* nextRunFromNow(rule, "Europe/London"), DateTime.formatIso).pipe(Option.getOrNull), "2026-12-06T19:00:00.000Z");
			yield* TestClock.adjust("1 minute");
			// Exactly at the time, the run is the next day's: the sweep has claimed this one.
			assert.strictEqual(Option.map(yield* nextRunFromNow(rule, "Europe/London"), DateTime.formatIso).pipe(Option.getOrNull), "2026-12-07T19:00:00.000Z");
		}),
	);

	it.effect("of a one-time schedule whose time has passed is none", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(DateTime.toEpochMillis(utc("2026-12-09T00:00:00Z")));
			assert.isTrue(Option.isNone(yield* nextRunFromNow({ freq: "once", runAt: "2026-12-08T19:00" }, "Asia/Kolkata")));
		}),
	);
});

describe("a rule in plain English", () => {
	it("names the cadence and the time", () => {
		assert.strictEqual(describeRule({ freq: "once", runAt: "2026-12-08T19:00" }), "Once, on 8 Dec 2026 at 7:00 PM");
		assert.strictEqual(describeRule({ freq: "hourly", minute: 0 }), "Every hour, on the hour");
		assert.strictEqual(describeRule({ freq: "hourly", minute: 15 }), "Every hour at 15 past");
		assert.strictEqual(describeRule({ freq: "daily", hour: 0, minute: 5 }), "Every day at 12:05 AM");
		assert.strictEqual(describeRule({ freq: "weekly", byweekday: [1], hour: 9, minute: 0 }), "Every Monday at 9:00 AM");
		assert.strictEqual(describeRule({ freq: "weekly", byweekday: [5, 3, 1], hour: 12, minute: 0 }), "Every Monday, Wednesday and Friday at 12:00 PM");
		assert.strictEqual(describeRule({ freq: "weekly", byweekday: [1, 2, 3, 4, 5], hour: 9, minute: 0 }), "Every weekday at 9:00 AM");
		assert.strictEqual(describeRule({ freq: "monthly", bymonthday: 1, hour: 9, minute: 0 }), "Every month on the 1st at 9:00 AM");
		assert.strictEqual(describeRule({ freq: "monthly", bymonthday: 31, hour: 9, minute: 0 }), "Every month on the 31st (or the month's last day) at 9:00 AM");
		assert.strictEqual(describeRule({ freq: "daily", hour: 10, minute: 0, until: "2026-12-18" }), "Every day at 10:00 AM, until 18 Dec 2026");
	});
});
