import sprite from "lucide-static/sprite.svg?raw";
import tags from "lucide-static/tags.json";
import { describe, expect, it } from "vitest";
import { iconSections } from "./iconSections";

describe("Workspace icon catalog", () => {
	it("offers only symbols present in the shipped Lucide sprite", () => {
		const ids = new Set(Array.from(sprite.matchAll(/<symbol id="([^"]+)"/g), (match) => match[1]));
		for (const fallback of ["folder", "layout-dashboard"]) {
			const suggested = iconSections("", tags, null, fallback).flatMap(({ icons }) => icons);
			expect(suggested).toContain(fallback);
			expect(suggested.filter((name) => !ids.has(name))).toEqual([]);
			expect(new Set(suggested).size).toBe(suggested.length);
		}
		expect(Object.keys(tags).filter((name) => !ids.has(name))).toEqual([]);
	});

	it("ranks names ahead of tags and keeps a custom selection available when browsing", () => {
		const catalog = { sun: ["night"], "night-sky": [], night: [], "moon-star": ["evening"] };
		expect(iconSections(" NIGHT ", catalog)[0]?.icons).toEqual(["night", "night-sky", "sun"]);
		expect(iconSections("moon star", catalog)[0]?.icons).toEqual(["moon-star"]);
		expect(iconSections("evening", catalog)[0]?.icons).toEqual(["moon-star"]);
		expect(iconSections("dawn", catalog)).toEqual([]);
		expect(iconSections("", catalog, "moon-star")[0]?.icons).toContain("moon-star");
	});
});
