import { describe, expect, it } from "vitest";
import { delimiterFor, isNumericColumn, parseDelimited } from "./csv";

describe("web/side-panel/csv", () => {
	it("parses RFC 4180 CSV with BOM, CRLF, quoted delimiters, newlines, escaped quotes, and blank lines", () => {
		const input = '\ufeffname,note,amount\r\n"Alice, Jr.","line 1\nline ""2""",$1,200.50\r\n\r\nBob,plain,42\n';
		const parsed = parseDelimited(input, ",", 10);
		expect(parsed).toEqual({
			rows: [
				["name", "note", "amount"],
				["Alice, Jr.", 'line 1\nline "2"', "$1", "200.50"],
				["Bob", "plain", "42"],
			],
			more: 0,
		});
	});

	it("parses TSV and respects row limit while counting skipped rows", () => {
		const tsv = "a\tb\n1\t2\n3\t4\n5\t6";
		expect(parseDelimited(tsv, "\t", 2)).toEqual({
			rows: [
				["a", "b"],
				["1", "2"],
			],
			more: 2,
		});

		expect(parseDelimited("", ",", 5)).toEqual({ rows: [], more: 0 });
	});

	it("detects delimiter from filename extension or media type", () => {
		expect(delimiterFor("data.TSV", "text/plain")).toBe("\t");
		expect(delimiterFor("data.txt", "text/tab-separated-values")).toBe("\t");
		expect(delimiterFor("data.csv", "text/csv")).toBe(",");
		expect(delimiterFor("data.txt", "text/plain")).toBe(",");
	});

	it("identifies numeric columns with optional currency, signs, commas, decimals, and percents", () => {
		const rows = [
			["Alpha", "$1,200.50", "-45%", ""],
			["Beta", "€300", "+12.5", "   "],
			["Gamma", "", "₹99", ""],
		];
		expect(isNumericColumn(rows, 0)).toBe(false);
		expect(isNumericColumn(rows, 1)).toBe(true);
		expect(isNumericColumn(rows, 2)).toBe(true);
		expect(isNumericColumn(rows, 3)).toBe(false);
		expect(isNumericColumn([], 0)).toBe(false);
	});
});
