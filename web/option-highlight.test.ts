// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./option-highlight";

function list(checked: boolean) {
	document.body.innerHTML = `
		<div data-selection>
			<div role="option" id="disabled" data-disabled></div>
			<div role="option" id="first"></div>
			<div role="option" id="picked" ${checked ? 'data-state="checked"' : ""}></div>
			<div role="option" id="hovered" data-highlighted><span id="inner"></span></div>
		</div>
		<div id="outside"></div>`;
	const moves: string[] = [];
	for (const option of Array.from(document.querySelectorAll("[role=option]"))) option.addEventListener("pointermove", () => moves.push(option.id));
	return moves;
}

function leave(from: string, to: string | null, pointerType = "mouse") {
	const target = document.getElementById(from);
	const relatedTarget = to ? document.getElementById(to) : null;
	const event = new PointerEvent("pointerout", { bubbles: true, pointerType, relatedTarget });
	target?.dispatchEvent(event);
}

beforeEach(() => {
	document.body.replaceChildren();
});

describe("option-highlight", () => {
	it("puts the highlight back on the picked option when the pointer leaves the list", () => {
		const moves = list(true);
		leave("inner", "outside");
		expect(moves).toEqual(["picked"]);
	});

	it("puts it on the first enabled option when none is picked", () => {
		const moves = list(false);
		leave("hovered", null);
		expect(moves).toEqual(["first"]);
	});

	it("leaves it alone when the pointer moves to another option", () => {
		const moves = list(true);
		leave("hovered", "first");
		expect(moves).toEqual([]);
	});

	it("ignores touch, options without the highlight, and other targets", () => {
		const moves = list(true);
		leave("hovered", "outside", "touch");
		leave("first", "outside");
		leave("outside", null);
		document.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
		expect(moves).toEqual([]);
	});

	it("ignores a list with no highlight target", () => {
		const spy = vi.fn();
		document.body.innerHTML = `<div data-selection><div role="option" data-highlighted id="only" data-disabled></div></div>`;
		document.getElementById("only")?.addEventListener("pointermove", spy);
		leave("only", null);
		expect(spy).not.toHaveBeenCalled();
	});
});
