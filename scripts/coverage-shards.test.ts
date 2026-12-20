import { describe, expect, it } from "vitest";
import { type FileCoverage, mergeIstanbul } from "./coverage-shards.ts";

function component(...counts: number[]): FileCoverage {
	const loc = { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } };
	return {
		path: "Widget.vue",
		statementMap: Object.fromEntries(counts.map((_, i) => [i, { ...loc, start: { line: i + 1, column: 0 } }])),
		s: Object.fromEntries(counts.entries()),
		fnMap: { 0: { name: "render", decl: loc, loc, line: 1 } },
		f: { 0: 0 },
		branchMap: { 0: { loc, type: "if", locations: [loc, loc], line: 1 } },
		b: { 0: [0, 0] },
	};
}

describe("Vitest shard coverage", () => {
	it("keeps the executed Vue map and its uncovered statements in either shard order", () => {
		const loaded = { widget: component(1, 0) };
		const unloaded = { widget: component(0, 0, 0) };
		for (const order of [
			[loaded, unloaded],
			[unloaded, loaded],
		]) {
			expect(mergeIstanbul(order).widget).toEqual(component(1, 0));
		}
	});

	it("counts files missed by every shard, including a component with an empty transform", () => {
		const merged = mergeIstanbul([{ widget: component() }, { widget: component(0, 0) }, { widget: component() }]);
		expect(merged.widget).toEqual(component(0, 0));
	});

	it("combines hits across executed shards, including hits only on a function or branch", () => {
		const other = component(0, 0);
		other.f[0] = 2;
		other.b[0] = [1, 1];
		const file = mergeIstanbul([{ widget: component(1, 0) }, { widget: other }, { widget: component(2, 1) }]).widget;
		expect(file?.s).toEqual({ 0: 3, 1: 1 });
		expect(file?.f).toEqual({ 0: 2 });
		expect(file?.b).toEqual({ 0: [1, 1] });
	});

	it("refuses to assign hits to unrelated locations when both shards executed the file", () => {
		const shifted = component(1);
		shifted.statementMap[0]!.start.line = 10;
		expect(() => mergeIstanbul([{ widget: component(1) }, { widget: shifted }])).toThrow(/Incompatible coverage maps for widget/);
	});
});
