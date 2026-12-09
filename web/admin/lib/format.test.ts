import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// frappe-ui's dayjs, as format.ts chains it: midnight UTC tonight.
vi.mock("frappe-ui", () => ({
	dayjs: () => ({ utc: () => ({ endOf: () => ({ add: () => ({ toISOString: () => new Date(2026, 10, 21, 5, 30).toISOString() }) }) }) }),
}));

const { creditValue, credits, date, dollars, lastActive, money, resetTime } = await import("./format");
const { settings } = await import("../store");

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 10, 20, 12));
});
afterEach(() => {
	vi.useRealTimers();
	settings.creditsPerUsd = 1000;
});

describe("format", () => {
	it("re-exports credits and money", () => {
		expect(credits(1000.4)).toBe("1,000");
		expect(money(1)).toBe("$1.00");
	});

	it("turns credits into dollars at the saved credit value", () => {
		expect(dollars(500)).toBe("$0.50");
		settings.creditsPerUsd = 100;
		expect(dollars(500)).toBe("$5.00");
	});

	it("writes what one credit is worth, or a dash for none", () => {
		expect(creditValue(1000)).toBe("$0.001");
		expect(creditValue(0)).toBe("—");
		expect(creditValue(-5)).toBe("—");
	});

	it("says Never or when for the last activity", () => {
		expect(lastActive(null)).toBe("Never");
		expect(lastActive(new Date(2026, 10, 20, 9).toISOString())).toBe("3 hours ago");
	});

	it("writes a full date, or a dash", () => {
		expect(date(null)).toBe("—");
		expect(date("2026-11-05")).toBe("5 Nov 2026");
	});

	it("gives the reset time in the viewer's clock", () => {
		expect(resetTime()).toBe("5:30 AM");
	});
});
