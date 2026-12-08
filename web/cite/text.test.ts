// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { TextSelector } from "./citations";
import { captureSelection, findQuote, findSource, resolveRange, SOURCE_ATTRIBUTE } from "./text";

function makeArea(html: string): HTMLElement {
	const area = document.createElement("div");
	area.innerHTML = html;
	document.body.appendChild(area);
	return area;
}

function selectNodes(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
	const range = document.createRange();
	range.setStart(startNode, startOffset);
	range.setEnd(endNode, endOffset);
	const selection = document.getSelection();
	if (!selection) throw new Error("Selection unavailable");
	selection.removeAllRanges();
	selection.addRange(range);
	return selection;
}

afterEach(() => {
	document.getSelection()?.removeAllRanges();
	document.body.innerHTML = "";
});

describe("web/cite/text", () => {
	describe("findQuote", () => {
		it("returns null for whitespace-only quotes", () => {
			const selector: TextSelector = { text: "   ", start: 0, end: 3, prefix: "", suffix: "" };
			expect(findQuote("hello world", selector)).toBeNull();
		});

		it("matches at exact offsets when context matches", () => {
			const text = "alpha beta gamma";
			const selector: TextSelector = { text: "beta", start: 6, end: 10, prefix: "alpha ", suffix: " gamma" };
			expect(findQuote(text, selector)).toEqual({ start: 6, end: 10 });
		});

		it("disambiguates repeated quotes using prefix and suffix after position drift", () => {
			const text = "intro extra foo one bar and foo two bar end";
			const selector: TextSelector = { text: "foo", start: 0, end: 3, prefix: "and ", suffix: " two" };
			expect(findQuote(text, selector)).toEqual({ start: 28, end: 31 });
		});

		it("returns null when repeated quotes have identical matching context", () => {
			const text = "x foo y and x foo y";
			const selector: TextSelector = { text: "foo", start: 2, end: 5, prefix: "x ", suffix: " y" };
			expect(findQuote(text, selector)).toBeNull();
		});

		it("falls back to the sole occurrence when context changed, and returns null when ambiguous or missing", () => {
			const selector: TextSelector = { text: "unique", start: 0, end: 6, prefix: "old ", suffix: " ctx" };
			expect(findQuote("new unique text", selector)).toEqual({ start: 4, end: 10 });
			expect(findQuote("new unique and unique text", selector)).toBeNull();
			expect(findQuote("no match here", selector)).toBeNull();
		});
	});

	describe("captureSelection and resolveRange", () => {
		it("returns null for null, collapsed, or invalid selections", () => {
			const area = makeArea(`<div ${SOURCE_ATTRIBUTE}="m1"><p>Hello world</p></div>`);
			expect(captureSelection(area, null)).toBeNull();

			const textNode = area.querySelector("p")!.firstChild!;
			const collapsed = selectNodes(textNode, 2, textNode, 2);
			expect(captureSelection(area, collapsed)).toBeNull();
		});

		it("captures a selection within a reply and resolves it back to the DOM range", () => {
			const area = makeArea(
				`<div ${SOURCE_ATTRIBUTE}="msg-42"><p>Hello   <strong>brave</strong> world</p><button>Copy</button><p>Second paragraph<br>line</p></div>`,
			);
			const p1 = area.querySelectorAll("p")[0]!;
			const strongText = p1.querySelector("strong")!.firstChild!;
			const p2 = area.querySelectorAll("p")[1]!;
			const selection = selectNodes(p1.firstChild!, 0, p2.firstChild!, 6);

			const captured = captureSelection(area, selection);
			expect(captured).not.toBeNull();
			expect(captured!.messageId).toBe("msg-42");
			expect(captured!.selector.text).toBe("Hello   brave world\nSecond");
			expect(captured!.selector.suffix).toContain(" paragraph line");
			expect(captured!.range.toString()).toContain("brave");

			const resolved = resolveRange(captured!.source, captured!.selector);
			expect(resolved).not.toBeNull();
			expect(resolved!.toString()).toContain("Hello");
			expect(resolved!.toString()).toContain("Second");
			expect(strongText.textContent).toBe("brave");
		});

		it("handles whitespace-only selections, excluded elements, cross-reply selections, and outside-area selections", () => {
			const area = makeArea(
				`<div ${SOURCE_ATTRIBUTE}="m1"><p>   </p><button>Click me</button><p>First reply</p></div><div ${SOURCE_ATTRIBUTE}="m2"><p>Second reply</p></div><div ${SOURCE_ATTRIBUTE}=""><p>No id</p></div>`,
			);
			const outside = makeArea(`<div ${SOURCE_ATTRIBUTE}="m-out"><p>Outside area</p></div>`);

			// Whitespace-only selection
			const wsNode = area.querySelectorAll("p")[0]!.firstChild!;
			expect(captureSelection(area, selectNodes(wsNode, 0, wsNode, 3))).toBeNull();

			// Excluded element selection
			const btnNode = area.querySelector("button")!.firstChild!;
			expect(captureSelection(area, selectNodes(btnNode, 0, btnNode, 5))).toBeNull();

			// Cross-reply selection
			const firstP = area.querySelectorAll("p")[1]!.firstChild!;
			const secondP = area.querySelectorAll("p")[2]!.firstChild!;
			expect(captureSelection(area, selectNodes(firstP, 0, secondP, 4))).toBeNull();

			// Missing messageId attribute value
			const noIdP = area.querySelectorAll("p")[3]!.firstChild!;
			expect(captureSelection(area, selectNodes(noIdP, 0, noIdP, 5))).toBeNull();

			// Outside area
			const outP = outside.querySelector("p")!.firstChild!;
			expect(captureSelection(area, selectNodes(outP, 0, outP, 5))).toBeNull();
		});

		it("handles double-space boundary, triple-click end offset 0, and surrogate pairs in context", () => {
			const emojiPrefix = `${"a".repeat(31)}😀`;
			const emojiSuffix = `😀${"b".repeat(31)}`;
			const area = makeArea(
				`<div ${SOURCE_ATTRIBUTE}="m-surr"><p>${emojiPrefix}  target  ${emojiSuffix}</p><p>Next block</p></div>`,
			);
			const p1 = area.querySelectorAll("p")[0]!;
			const p2 = area.querySelectorAll("p")[1]!;
			const t1 = p1.firstChild as Text;
			const start = t1.data.indexOf("target") - 1; // second space of double space
			const end = t1.data.indexOf("target") + "target".length;
			const captured = captureSelection(area, selectNodes(t1, start, t1, end));
			expect(captured).not.toBeNull();
			expect(captured!.selector.text).toBe(" target");
			// Surrogate pair should not be split in prefix or suffix
			expect(captured!.selector.prefix.endsWith("\ud83d")).toBe(false);
			expect(captured!.selector.suffix.startsWith("\ude00")).toBe(false);

			// Triple-click style range ending at offset 0 of next block
			const triple = captureSelection(area, selectNodes(t1, 0, p2.firstChild!, 0));
			expect(triple).not.toBeNull();
			expect(triple!.selector.text).toContain("target");
			expect(triple!.selector.text).not.toContain("Next");
		});

		it("returns null from resolveRange when text is missing or empty, and skips comment and empty text nodes", () => {
			const area = makeArea(`<div ${SOURCE_ATTRIBUTE}="m1"><!-- ignored --><p>Actual content</p></div>`);
			const source = area.firstElementChild as HTMLElement;
			source.querySelector("p")!.appendChild(document.createTextNode(""));
			const missing: TextSelector = { text: "Not present", start: 0, end: 11, prefix: "", suffix: "" };
			expect(resolveRange(source, missing)).toBeNull();

			const present: TextSelector = { text: "Actual content", start: 0, end: 14, prefix: "", suffix: "" };
			const resolved = resolveRange(source, present);
			expect(resolved?.toString()).toBe("Actual content");

			const emptySource = document.createElement("div");
			expect(resolveRange(emptySource, missing)).toBeNull();
		});
	});

	describe("findSource", () => {
		it("finds a reply element by its message id attribute", () => {
			makeArea(`<div ${SOURCE_ATTRIBUTE}="msg:1/2"><p>Found</p></div>`);
			const el = findSource("msg:1/2");
			expect(el).not.toBeNull();
			expect(el?.textContent).toBe("Found");
			expect(findSource("missing")).toBeNull();
		});
	});
});
