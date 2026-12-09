import { describe, expect, it } from "vitest";
import { cardSubject } from "./labels";

describe("web/genui/labels", () => {
	it("wraps trimmed title in curly quotes or falls back to generic label", () => {
		expect(cardSubject("Revenue Breakdown")).toBe("“Revenue Breakdown”");
		expect(cardSubject("  Monthly Spend  ")).toBe("“Monthly Spend”");
		expect(cardSubject("   ")).toBe("a chart or table");
		expect(cardSubject("")).toBe("a chart or table");
		expect(cardSubject(undefined)).toBe("a chart or table");
	});
});
