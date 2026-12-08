import { describe, expect, it } from "vitest";
import { systemLines } from "./system-spend";

describe("systemLines", () => {
	it("gives the known lines in order with null numbers while loading", () => {
		const lines = systemLines(undefined);
		expect(lines.map((line) => line.functionId)).toEqual(["thread-title", "reply-suggestions", "memory-embed", "workspace-index", "workspace-search"]);
		expect(lines.every((line) => line.usd === null && line.calls === null)).toBe(true);
	});

	it("fills the known lines, with 0 for a call that did not run", () => {
		const lines = systemLines({ usd: 1.5, calls: 12, byFunction: [{ functionId: "memory-embed", usd: 0.5, calls: 10 }] });
		expect(lines[0]).toMatchObject({ functionId: "thread-title", label: "Chat names", usd: 0, calls: 0 });
		expect(lines[2]).toMatchObject({ functionId: "memory-embed", label: "Memory", usd: 0.5, calls: 10 });
		expect(lines).toHaveLength(5);
	});

	it("adds unknown calls at the end, named by their id", () => {
		const lines = systemLines({ usd: 2, calls: 3, byFunction: [{ functionId: "new-thing", usd: 2, calls: 3 }] });
		expect(lines).toHaveLength(6);
		expect(lines[5]).toEqual({ functionId: "new-thing", label: "new-thing", what: "", usd: 2, calls: 3 });
	});
});
