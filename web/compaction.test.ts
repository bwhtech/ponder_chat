import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { compacting, summarizedThrough } from "./compaction";

function message(role: UIMessage["role"], parts: unknown[]): UIMessage {
	return { id: Math.random().toString(36), role, parts: parts as UIMessage["parts"] };
}

const compaction = (data: unknown) => ({ type: "data-compaction", data });

describe("compacting", () => {
	it("is true while the reply's last part is a running compaction", () => {
		expect(compacting(message("assistant", [compaction({ state: "running" })]))).toBe(true);
	});

	it("is false otherwise", () => {
		expect(compacting(undefined)).toBe(false);
		expect(compacting(message("user", [compaction({ state: "running" })]))).toBe(false);
		expect(compacting(message("assistant", []))).toBe(false);
		expect(compacting(message("assistant", [compaction({ state: "done", through: "m1" })]))).toBe(false);
		expect(compacting(message("assistant", [compaction({ state: "running" }), { type: "text", text: "x" }]))).toBe(false);
		expect(compacting(message("assistant", [{ type: "data-compaction" }]))).toBe(false);
	});
});

describe("summarizedThrough", () => {
	it("gives the newest finished summary's last message", () => {
		const messages = [
			message("assistant", [compaction({ state: "done", through: "old" })]),
			message("user", [{ type: "text", text: "q" }]),
			message("assistant", [compaction({ state: "done", through: "new" }), { type: "text", text: "a" }]),
		];
		expect(summarizedThrough(messages)).toBe("new");
	});

	it("skips running, failed and incomplete summaries", () => {
		const messages = [
			message("assistant", [compaction({ state: "done", through: "kept" })]),
			message("assistant", [compaction({ state: "failed" })]),
			message("assistant", [compaction({ state: "done" })]),
			message("assistant", [compaction({ state: "running" })]),
			message("assistant", [{ type: "data-compaction" }]),
		];
		expect(summarizedThrough(messages)).toBe("kept");
	});

	it("is undefined with no summary", () => {
		expect(summarizedThrough([])).toBeUndefined();
		expect(summarizedThrough([message("user", [{ type: "text", text: "q" }])])).toBeUndefined();
	});
});
