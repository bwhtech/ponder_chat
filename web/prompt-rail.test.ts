import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { hasRoom, markScale, previewText, RAIL_GUTTER, RAIL_MIN_ITEMS, RAIL_PITCH, railHeight, railIndex, railItems, railTop } from "./prompt-rail";

type Part = UIMessage["parts"][number];

const user = (id: string, ...parts: Part[]): UIMessage => ({ id, role: "user", parts });
const assistant = (id: string, ...parts: Part[]): UIMessage => ({ id, role: "assistant", parts });
const text = (value: string): Part => ({ type: "text", text: value });
const file = (filename?: string): Part => ({ type: "file", mediaType: "application/pdf", url: "blob:x", filename });

describe("railItems", () => {
	it("makes one item per message the person sent, with the turn's ids and the reply", () => {
		const items = railItems([
			user("u1", text("First question")),
			assistant("a1", text("First answer")),
			user("u2", text("Second question")),
			assistant("a2", text("Part one")),
			assistant("a3", text("Part two")),
		]);
		expect(items).toEqual([
			{ id: "u1", turn: ["u1", "a1"], prompt: "First question", reply: "First answer" },
			{ id: "u2", turn: ["u2", "a2", "a3"], prompt: "Second question", reply: "Part two" },
		]);
	});

	it("skips messages before the first one the person sent", () => {
		const items = railItems([{ id: "s0", role: "system", parts: [text("You are helpful")] }, assistant("a0", text("Welcome!")), user("u1", text("Hi"))]);
		expect(items).toEqual([{ id: "u1", turn: ["u1"], prompt: "Hi", reply: "" }]);
	});

	it("keeps a turn's system messages in the turn without taking them as the reply", () => {
		const items = railItems([user("u1", text("Hi")), assistant("a1", text("Hello")), { id: "s1", role: "system", parts: [text("Note")] }]);
		expect(items[0]).toEqual({ id: "u1", turn: ["u1", "a1", "s1"], prompt: "Hi", reply: "Hello" });
	});

	it("takes the reply's last non-empty text part, and keeps an earlier reply when a later one has no text", () => {
		const items = railItems([
			user("u1", text("Look it up")),
			assistant("a1", text("Let me look that up"), { type: "step-start" }, text("The answer is 42."), text("   ")),
			assistant("a2", { type: "step-start" }),
		]);
		expect(items[0]?.reply).toBe("The answer is 42.");
	});

	it("joins the person's text parts with new lines", () => {
		expect(railItems([user("u1", text("one"), file("a.pdf"), text("two"))])[0]?.prompt).toBe("one\ntwo");
	});

	it("names the files of a message with no text", () => {
		expect(railItems([user("u1", file("a.pdf"), file("b.png"))])[0]?.prompt).toBe("a.pdf, b.png");
		expect(railItems([user("u1", text("  "), file("a.pdf"))])[0]?.prompt).toBe("a.pdf");
	});

	it("counts files without names", () => {
		expect(railItems([user("u1", file())])[0]?.prompt).toBe("An attached file");
		expect(railItems([user("u1", file("a.pdf"), file())])[0]?.prompt).toBe("2 attached files");
	});

	it("gives an empty prompt for a message with neither text nor files", () => {
		expect(railItems([user("u1", { type: "step-start" })])[0]?.prompt).toBe("");
	});

	it("gives no items for no messages", () => {
		expect(railItems([])).toEqual([]);
	});
});

describe("previewText", () => {
	it("reads Markdown as plain text on one line", () => {
		expect(previewText("# Title\n\nSome **bold** and _italic_ and `code`.\n\n> A quote")).toBe("Title Some bold and italic and code. A quote");
	});

	it("keeps list items and table cells apart", () => {
		expect(previewText("- one\n- two\n\n1. three")).toBe("one two three");
		expect(previewText("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a b 1 2");
	});

	it("keeps code blocks and link text, and an image's alt text", () => {
		expect(previewText("```js\nconst a = 1;\n```\nSee [the docs](https://example.com) ![a chart](c.png)")).toBe("const a = 1; See the docs a chart");
	});

	it("drops HTML, rules, line breaks and link definitions as spaces", () => {
		expect(previewText("a<b>b</b>c\n\n***\n\nline1  \nline2\n\n[ref]: https://example.com")).toBe("a b c line1 line2");
	});

	it("shows escaped characters and HTML entities as text", () => {
		expect(previewText("\\*not bold\\* a &amp; b &lt;tag&gt; &quot;q&quot; it&#39;s")).toBe(`*not bold* a & b <tag> "q" it's`);
		// Code shows what was typed, as the reply does.
		expect(previewText("Use `&lt;div&gt;` here\n\n```\na &amp;&amp; b\n```")).toBe("Use &lt;div&gt; here a &amp;&amp; b");
	});

	it("gives an empty string for empty or blank Markdown, and for an empty link", () => {
		expect(previewText("")).toBe("");
		expect(previewText("  \n\n ")).toBe("");
		expect(previewText("[](https://example.com)")).toBe("");
	});

	it("reads only the start of a long reply", () => {
		const long = `${"word ".repeat(400)}TAIL`;
		const preview = previewText(long);
		expect(preview.startsWith("word word")).toBe(true);
		expect(preview).not.toContain("TAIL");
		expect(preview.length).toBeLessThanOrEqual(1_500);
	});
});

describe("railTop", () => {
	it("spreads marks from top to bottom, and centres a lone mark", () => {
		expect(railTop(0, 5)).toBe(0);
		expect(railTop(2, 5)).toBe(50);
		expect(railTop(4, 5)).toBe(100);
		expect(railTop(0, 1)).toBe(50);
		expect(railTop(0, 0)).toBe(50);
	});
});

describe("railIndex", () => {
	it("picks the nearest mark to the pointer", () => {
		const rail = { count: 5, top: 100, height: 200 };
		expect(railIndex({ ...rail, y: 100 })).toBe(0);
		expect(railIndex({ ...rail, y: 140 })).toBe(1);
		expect(railIndex({ ...rail, y: 200 })).toBe(2);
		expect(railIndex({ ...rail, y: 300 })).toBe(4);
	});

	it("clamps a pointer past either end of the rail", () => {
		expect(railIndex({ count: 5, top: 100, height: 200, y: 0 })).toBe(0);
		expect(railIndex({ count: 5, top: 100, height: 200, y: 900 })).toBe(4);
	});

	it("gives the first mark for fewer than two marks or a rail with no height", () => {
		expect(railIndex({ count: 1, top: 0, height: 100, y: 80 })).toBe(0);
		expect(railIndex({ count: 5, top: 0, height: 0, y: 80 })).toBe(0);
	});
});

describe("railHeight", () => {
	it("gives one pitch per gap between marks, capped to the chat area", () => {
		expect(railHeight(RAIL_MIN_ITEMS)).toBe(`min(${2 * RAIL_PITCH}px, calc(100% - 8rem))`);
		expect(railHeight(11)).toBe(`min(${10 * RAIL_PITCH}px, calc(100% - 8rem))`);
	});

	it("never goes below one pixel", () => {
		expect(railHeight(1)).toBe("min(1px, calc(100% - 8rem))");
		expect(railHeight(0)).toBe("min(1px, calc(100% - 8rem))");
	});
});

describe("hasRoom", () => {
	it("needs the gutter on each side of the 720px column", () => {
		expect(hasRoom(720 + 2 * RAIL_GUTTER)).toBe(true);
		expect(hasRoom(1440)).toBe(true);
		expect(hasRoom(720 + 2 * RAIL_GUTTER - 1)).toBe(false);
		expect(hasRoom(375)).toBe(false);
	});
});

describe("markScale", () => {
	it("draws the hovered mark widest and its neighbours narrower", () => {
		const widths = [0, 1, 2, 3, 10, null].map((distance) => markScale(distance));
		expect(widths[0]).toBe("scale-x-100");
		expect(new Set(widths.slice(0, 4)).size).toBe(4);
		expect(widths[4]).toBe(widths[3]);
		expect(widths[5]).toBe(widths[3]);
	});
});
