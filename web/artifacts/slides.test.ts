// @vitest-environment happy-dom
import DOMPurify from "dompurify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	finishedSlides,
	framedDeck,
	presentedDeck,
	SLIDE_GAP,
	SLIDE_HEIGHT,
	SLIDE_WIDTH,
	slideCount,
	standaloneDeck,
} from "./slides";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("web/artifacts/slides", () => {
	it("exports standard 16:9 canvas dimensions", () => {
		expect(SLIDE_WIDTH).toBe(1280);
		expect(SLIDE_HEIGHT).toBe(720);
		expect(SLIDE_GAP).toBe(32);
	});

	it("counts opening section tags case-insensitively", () => {
		expect(slideCount("")).toBe(0);
		expect(slideCount("<p>no slides</p><sections>ignored</sections>")).toBe(0);
		expect(slideCount("<section><h1>One</h1></section><SECTION class=\"dark\"><h2>Two</h2></SECTION>")).toBe(2);
	});

	it("returns only finished slides up to the last closing section tag", () => {
		expect(finishedSlides("<section><h1>Streaming...")).toBe("");
		const html = "<style>h1{color:red}</style><section><h1>1</h1></section><section><h1>2</h1></SECTION><section><h1>3";
		expect(finishedSlides(html)).toBe("<style>h1{color:red}</style><section><h1>1</h1></section><section><h1>2</h1></SECTION>");
	});

	it("builds a sanitized framed deck with panel styles and CSP", () => {
		const sanitizeSpy = vi.spyOn(DOMPurify, "sanitize").mockReturnValue("<style>h1 { color: navy; }</style><section><h1>Title</h1></section>");
		const html = '<style>h1 { color: navy; }</style><section><h1>Title</h1><script>alert(1)</script></section>';
		const out = framedDeck(html);
		expect(sanitizeSpy).toHaveBeenCalledWith(html, { FORCE_BODY: true, ADD_TAGS: ["style"] });
		expect(out).toContain("<!doctype html>");
		expect(out).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
		expect(out).toContain("<title>Slides</title>");
		// A link would otherwise open in the frame, in place of the deck.
		expect(out).toContain('<base target="_blank">');
		expect(out).toContain("background: transparent; overflow: hidden;");
		expect(out).toContain("<style>h1 { color: navy; }</style><section><h1>Title</h1></section>");
		expect(out).not.toContain("<script");
	});

	it("builds a presented deck with black background", () => {
		const out = presentedDeck("<section><h1>Present</h1></section>");
		expect(out).toContain("html, body { background: #000; overflow: hidden; }");
		expect(out).toContain("<h1>Present</h1>");
	});

	it("builds a standalone downloadable deck with print rules and escaped title", () => {
		const out = standaloneDeck("<section><h1>Deck</h1></section>", 'Q1 & "Q2" <Report>');
		expect(out).toContain("<title>Q1 &#38; &#34;Q2&#34; &#60;Report&#62;</title>");
		expect(out).toContain(`@page { size: ${SLIDE_WIDTH}px ${SLIDE_HEIGHT}px; margin: 0; }`);
		expect(out).toContain("@media print");
		expect(out).toContain("break-after: page");
	});
});
