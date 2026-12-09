import { describe, expect, it } from "vitest";
import { amount, count, credits, money, plural } from "./numbers";

describe("count", () => {
	it("groups thousands and keeps one decimal", () => {
		expect(count(10000)).toBe("10,000");
		expect(count(47.34)).toBe("47.3");
		expect(count(0)).toBe("0");
	});
});

describe("plural", () => {
	it("uses the singular for exactly one", () => {
		expect(plural(1, "member")).toBe("1 member");
		expect(plural(0, "member")).toBe("0 members");
		expect(plural(3, "member")).toBe("3 members");
		expect(plural(1200, "person", "people")).toBe("1,200 people");
		expect(plural(1, "person", "people")).toBe("1 person");
	});
});

describe("credits", () => {
	it("keeps a decimal under 100 and rounds from 100 up", () => {
		expect(credits(47.34)).toBe("47.3");
		expect(credits(99.96)).toBe("100");
		expect(credits(100.4)).toBe("100");
		expect(credits(1000.6)).toBe("1,001");
	});
});

describe("money", () => {
	it("writes dollars with cents", () => {
		expect(money(0)).toBe("$0.00");
		expect(money(0.05)).toBe("$0.05");
		expect(money(1234.5)).toBe("$1,234.50");
		expect(money(-2)).toBe("-$2.00");
	});

	it("shows up to 4 decimals under a cent", () => {
		expect(money(0.0018)).toBe("$0.0018");
		expect(money(0.001)).toBe("$0.001");
	});

	it("says <$0.0001 for amounts smaller than that", () => {
		expect(money(0.00001)).toBe("<$0.0001");
	});
});

describe("amount", () => {
	it("shows whole amounts without cents", () => {
		expect(amount(1200)).toBe("$1,200");
		expect(amount(12.5, "EUR")).toBe("€12.50");
	});

	it("falls back to the number and the code for an unknown currency", () => {
		expect(amount(12, "NOT-A-CODE")).toBe("12 NOT-A-CODE");
	});
});
