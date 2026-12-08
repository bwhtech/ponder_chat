import { describe, expect, it } from "vitest";
import { reactive } from "vue";
import { isMessages, isRecord, plainCopy } from "./json";

describe("isRecord", () => {
	it("accepts plain objects only", () => {
		expect(isRecord({})).toBe(true);
		expect(isRecord({ a: 1 })).toBe(true);
		expect(isRecord(null)).toBe(false);
		expect(isRecord([])).toBe(false);
		expect(isRecord("text")).toBe(false);
		expect(isRecord(3)).toBe(false);
		expect(isRecord(undefined)).toBe(false);
	});
});

describe("isMessages", () => {
	it("accepts messages with an id, a known role and parts", () => {
		expect(isMessages([])).toBe(true);
		expect(
			isMessages([
				{ id: "1", role: "user", parts: [] },
				{ id: "2", role: "assistant", parts: [{ type: "text", text: "hi" }] },
				{ id: "3", role: "system", parts: [] },
			]),
		).toBe(true);
	});

	it("rejects anything else", () => {
		expect(isMessages("nope")).toBe(false);
		expect(isMessages({ id: "1" })).toBe(false);
		expect(isMessages([{ id: 1, role: "user", parts: [] }])).toBe(false);
		expect(isMessages([{ id: "1", role: "robot", parts: [] }])).toBe(false);
		expect(isMessages([{ id: "1", role: "user", parts: "x" }])).toBe(false);
		expect(isMessages([null])).toBe(false);
	});
});

describe("plainCopy", () => {
	it("returns equal plain data, not the same object or a proxy", () => {
		const source = reactive({ a: 1, nested: { b: [1, 2] } });
		const copy = plainCopy(source);
		expect(copy).toEqual({ a: 1, nested: { b: [1, 2] } });
		expect(copy).not.toBe(source);
		copy.nested.b.push(3);
		expect(source.nested.b).toEqual([1, 2]);
	});
});
