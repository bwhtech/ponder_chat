import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clockTime, dayAndTime, fromNow, fullDate, shortDay, when, whenShort } from "./dates";

// Local times, so the expectations hold in any time zone.
const NOW = new Date(2026, 10, 20, 12, 0, 0);
const at = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month, day, hour, minute).toISOString();
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("when", () => {
	it("is relative within a week, with dayjs's steps", () => {
		expect(when(ago(10 * SECOND))).toBe("a few seconds ago");
		expect(when(ago(60 * SECOND))).toBe("a minute ago");
		expect(when(ago(5 * MINUTE))).toBe("5 minutes ago");
		expect(when(ago(50 * MINUTE))).toBe("an hour ago");
		expect(when(ago(3 * HOUR))).toBe("3 hours ago");
		expect(when(ago(23 * HOUR))).toBe("a day ago");
		expect(when(ago(3 * DAY))).toBe("3 days ago");
	});

	it("is a date from a week back, with the year when not this year", () => {
		expect(when(at(2026, 10, 5, 9))).toBe("5 Nov");
		expect(when(at(2025, 0, 2, 9))).toBe("2 Jan 2025");
	});
});

describe("whenShort", () => {
	it("formats compact relative times for phone rows, falling back to dates past a week", () => {
		expect(whenShort(ago(10 * SECOND))).toBe("now");
		expect(whenShort(ago(5 * MINUTE))).toBe("5m");
		expect(whenShort(ago(3 * HOUR))).toBe("3h");
		expect(whenShort(ago(3 * DAY))).toBe("3d");
		expect(whenShort(at(2026, 10, 5, 9))).toBe("5 Nov");
		expect(whenShort(at(2025, 0, 2, 9))).toBe("2 Jan 2025");
	});
});

describe("fromNow", () => {
	it("writes future times as 'in …'", () => {
		expect(fromNow(ahead(17 * HOUR))).toBe("in 17 hours");
		expect(fromNow(ahead(30 * SECOND))).toBe("in a few seconds");
	});

	it("reaches months and years", () => {
		expect(fromNow(ahead(30 * DAY))).toBe("in a month");
		expect(fromNow(ahead(90 * DAY))).toBe("in 3 months");
		expect(fromNow(ahead(330 * DAY))).toBe("in a year");
		expect(fromNow(ahead(3 * 365 * DAY))).toBe("in 3 years");
		expect(fromNow(ago(2 * 365 * DAY))).toBe("2 years ago");
	});
});

describe("shortDay and fullDate", () => {
	it("reads a date alone as that day here", () => {
		expect(shortDay("2026-11-05")).toBe("5 Nov");
		expect(fullDate("2026-01-31")).toBe("31 Jan 2026");
	});

	it("reads a full timestamp", () => {
		expect(fullDate(at(2024, 11, 25, 8))).toBe("25 Dec 2024");
	});
});

describe("clockTime", () => {
	it("writes a 12-hour time", () => {
		expect(clockTime(at(2026, 10, 20, 5, 30))).toBe("5:30 AM");
		expect(clockTime(at(2026, 10, 20, 0, 5))).toBe("12:05 AM");
		expect(clockTime(at(2026, 10, 20, 12, 0))).toBe("12:00 PM");
		expect(clockTime(at(2026, 10, 20, 17, 9))).toBe("5:09 PM");
	});
});

describe("dayAndTime", () => {
	it("says today, yesterday, a date, or a date with the year", () => {
		expect(dayAndTime(at(2026, 10, 20, 5, 30))).toBe("Today, 5:30 AM");
		expect(dayAndTime(at(2026, 10, 19, 23, 0))).toBe("Yesterday, 11:00 PM");
		expect(dayAndTime(at(2026, 10, 5, 9, 0))).toBe("5 Nov, 9:00 AM");
		expect(dayAndTime(at(2025, 10, 5, 9, 0))).toBe("5 Nov 2025, 9:00 AM");
	});
});
