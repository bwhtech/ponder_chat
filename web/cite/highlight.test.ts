// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Citation } from "./citations";
import { SOURCE_ATTRIBUTE } from "./text";

const warningMock = vi.fn<(...args: unknown[]) => void>();
vi.mock("../toasts", () => ({
	toast: {
		warning: (...args: unknown[]) => warningMock(...args),
	},
}));

import { markQuote, revealCitation } from "./highlight";

class FakeHighlight {
	ranges: Range[];
	constructor(...ranges: Range[]) {
		this.ranges = ranges;
	}
}

function makeCitation(overrides: Partial<Citation> = {}): Citation {
	return {
		messageId: "m1",
		text: "target phrase",
		start: 6,
		end: 19,
		prefix: "Hello ",
		suffix: " here",
		...overrides,
	};
}

const originalCss = globalThis.CSS;

function installHighlightApi() {
	const map = new Map<string, FakeHighlight>();
	vi.stubGlobal("Highlight", FakeHighlight);
	vi.stubGlobal("CSS", {
		escape: (value: string) => originalCss.escape(value),
		highlights: map,
	});
	return map;
}

function removeHighlightApi() {
	vi.unstubAllGlobals();
}

beforeEach(() => {
	warningMock.mockReset();
	vi.useFakeTimers();
});

afterEach(() => {
	removeHighlightApi();
	vi.useRealTimers();
	document.getSelection()?.removeAllRanges();
	document.body.innerHTML = "";
});

describe("web/cite/highlight", () => {
	it("markQuote returns a no-op when CSS Custom Highlight API is unsupported", () => {
		removeHighlightApi();
		const range = document.createRange();
		const unmark = markQuote(range);
		expect(() => unmark()).not.toThrow();
	});

	it("markQuote registers and cleans up a highlight without removing a newer one", () => {
		const registry = installHighlightApi();
		const r1 = document.createRange();
		const r2 = document.createRange();

		const unmark1 = markQuote(r1);
		expect(registry.has("ponder-cite-comment")).toBe(true);

		const unmark2 = markQuote(r2);
		const secondHighlight = registry.get("ponder-cite-comment");
		// Calling old unmark must not remove the replacement highlight
		unmark1();
		expect(registry.get("ponder-cite-comment")).toBe(secondHighlight);

		unmark2();
		expect(registry.has("ponder-cite-comment")).toBe(false);
	});

	it("revealCitation loads earlier messages until the source appears, scrolls, and flashes", async () => {
		const registry = installHighlightApi();
		const scrollSpy = vi.fn();
		let loads = 0;

		await revealCitation(makeCitation(), () => {
			loads += 1;
			if (loads === 2) {
				const div = document.createElement("div");
				div.setAttribute(SOURCE_ATTRIBUTE, "m1");
				const p = document.createElement("p");
				p.textContent = "Hello target phrase here";
				p.scrollIntoView = scrollSpy;
				div.appendChild(p);
				document.body.appendChild(div);
			}
			return loads <= 2;
		});

		expect(loads).toBe(2);
		expect(scrollSpy).toHaveBeenCalledWith({ block: "center" });
		expect(registry.has("ponder-cite-flash")).toBe(true);
		expect(warningMock).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1800);
		expect(registry.has("ponder-cite-flash")).toBe(false);
	});

	it("revealCitation replaces an active flash when called again before timeout", async () => {
		const registry = installHighlightApi();
		const div = document.createElement("div");
		div.setAttribute(SOURCE_ATTRIBUTE, "m1");
		const p = document.createElement("p");
		p.textContent = "Hello target phrase here";
		p.scrollIntoView = vi.fn();
		div.appendChild(p);
		document.body.appendChild(div);

		await revealCitation(makeCitation(), () => false);
		const first = registry.get("ponder-cite-flash");
		vi.advanceTimersByTime(900);

		await revealCitation(makeCitation(), () => false);
		const second = registry.get("ponder-cite-flash");
		expect(second).not.toBe(first);

		vi.advanceTimersByTime(1000);
		expect(registry.get("ponder-cite-flash")).toBe(second);

		vi.advanceTimersByTime(800);
		expect(registry.has("ponder-cite-flash")).toBe(false);
	});

	it("revealCitation falls back to DOM selection when Highlight API is unavailable", async () => {
		removeHighlightApi();
		const div = document.createElement("div");
		div.setAttribute(SOURCE_ATTRIBUTE, "m1");
		const p = document.createElement("p");
		p.textContent = "Hello target phrase here";
		p.scrollIntoView = vi.fn();
		div.appendChild(p);
		document.body.appendChild(div);

		await revealCitation(makeCitation(), () => false);
		expect(document.getSelection()?.toString()).toBe("target phrase");
	});

	it("revealCitation warns when source is missing or when quoted text changed", async () => {
		await revealCitation(makeCitation(), () => false);
		expect(warningMock).toHaveBeenCalledWith("The quoted reply is no longer in this chat. The quote is still saved.");

		warningMock.mockReset();
		const div = document.createElement("div");
		div.setAttribute(SOURCE_ATTRIBUTE, "m1");
		div.scrollIntoView = vi.fn();
		div.innerHTML = "<p>Completely different reply text</p>";
		document.body.appendChild(div);

		await revealCitation(makeCitation(), () => false);
		expect(div.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
		expect(warningMock).toHaveBeenCalledWith("The quoted text has changed. Showing the reply it came from.");
	});
});
