// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";

const loadSkillsMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("./skills", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./skills")>();
	return {
		...actual,
		loadSkills: (...args: unknown[]) => loadSkillsMock(...args),
	};
});

import { SkillMenu, useSkillPicker } from "./picker";
import { skills } from "./skills";

function makeArea(initialValue = "") {
	const area = document.createElement("div");
	const textarea = document.createElement("textarea");
	textarea.value = initialValue;
	area.appendChild(textarea);
	document.body.appendChild(area);
	return { area, textarea };
}

function keyEvent(key: string, opts: Partial<KeyboardEventInit> = {}) {
	const event = new KeyboardEvent("keydown", { key, cancelable: true, ...opts });
	const stopSpy = vi.spyOn(event, "stopPropagation");
	return { event, stopSpy };
}

beforeEach(() => {
	loadSkillsMock.mockReset();
	skills.value = [
		{ name: "summarize", description: "Condense long documents" },
		{ name: "sql-query", description: "Write SQL queries" },
		{ name: "review-sql", description: "Review SQL statements" },
	];
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("web/skills/picker", () => {
	it("exports async SkillMenu component and opens picker on $ anywhere or / only at start", async () => {
		expect(SkillMenu).toBeDefined();
		const text = ref("");
		const { area, textarea } = makeArea();
		const areaRef = ref<HTMLElement | null>(area);
		const picker = useSkillPicker(text, areaRef);

		expect(picker.open.value).toBe(false);
		expect(picker.matches.value).toEqual([]);

		// Type "$sql" mid-sentence
		text.value = "Help me $sql";
		textarea.value = text.value;
		textarea.setSelectionRange(text.value.length, text.value.length);
		picker.listeners.onInputCapture();
		await nextTick();

		expect(picker.typed.value).toEqual({ query: "sql", start: 8 });
		expect(picker.open.value).toBe(true);
		expect(loadSkillsMock).toHaveBeenCalledTimes(1);
		// Prefix match sorts ahead of substring match
		expect(picker.matches.value.map((s) => s.name)).toEqual(["sql-query", "review-sql"]);

		// "/" mid-sentence does not open
		text.value = "path /sql";
		textarea.value = text.value;
		textarea.setSelectionRange(text.value.length, text.value.length);
		picker.listeners.onInputCapture();
		await nextTick();
		expect(picker.typed.value).toBeNull();
		expect(picker.open.value).toBe(false);

		// "/" at start (allowing leading whitespace) opens
		text.value = "  /sum";
		textarea.value = text.value;
		textarea.setSelectionRange(text.value.length, text.value.length);
		picker.listeners.onClickCapture();
		await nextTick();
		expect(picker.typed.value).toEqual({ query: "sum", start: 2 });
		expect(picker.matches.value.map((s) => s.name)).toEqual(["summarize"]);
	});

	it("navigates with arrows, chooses skills with Enter/Tab, ignores Shift+Enter and composing, and handles Escape/focus/Backspace", async () => {
		const text = ref("Run $");
		const { area, textarea } = makeArea(text.value);
		const areaRef = ref<HTMLElement | null>(area);
		const picker = useSkillPicker(text, areaRef);

		textarea.setSelectionRange(5, 5);
		picker.listeners.onFocusinCapture();
		await nextTick();
		expect(picker.open.value).toBe(true);
		expect(picker.active.value).toBe(0);

		// Composing keydown is ignored
		const composing = keyEvent("ArrowDown", { isComposing: true });
		picker.listeners.onKeydownCapture(composing.event);
		expect(picker.active.value).toBe(0);

		// ArrowDown wraps around, ArrowUp wraps backward
		const down = keyEvent("ArrowDown");
		picker.listeners.onKeydownCapture(down.event);
		expect(down.event.defaultPrevented).toBe(true);
		expect(down.stopSpy).toHaveBeenCalled();
		expect(picker.active.value).toBe(1);

		// Keyup for ArrowDown while open does not syncCaret
		picker.listeners.onKeyupCapture(new KeyboardEvent("keyup", { key: "ArrowDown" }));

		const up = keyEvent("ArrowUp");
		picker.listeners.onKeydownCapture(up.event);
		expect(picker.active.value).toBe(0);

		const upWrap = keyEvent("ArrowUp");
		picker.listeners.onKeydownCapture(upWrap.event);
		expect(picker.active.value).toBe(2);

		// Shift+Enter is not intercepted
		const shiftEnter = keyEvent("Enter", { shiftKey: true });
		picker.listeners.onKeydownCapture(shiftEnter.event);
		expect(shiftEnter.event.defaultPrevented).toBe(false);

		// Enter chooses the active skill (index 2: review-sql)
		const enter = keyEvent("Enter");
		picker.listeners.onKeydownCapture(enter.event);
		await nextTick();
		expect(picker.chosen.value).toEqual(["review-sql"]);
		expect(text.value).toBe("Run ");

		// Choose when typed is null is a no-op
		await picker.choose(skills.value[0]!);
		expect(picker.chosen.value).toEqual(["review-sql"]);

		// Escape dismisses open menu, focusout dismisses, focusin re-opens
		text.value = "$";
		textarea.value = "$";
		textarea.setSelectionRange(1, 1);
		picker.listeners.onKeyupCapture(new KeyboardEvent("keyup", { key: "$" }));
		await nextTick();
		expect(picker.open.value).toBe(true);
		// Chosen skill is excluded from matches
		expect(picker.matches.value.map((s) => s.name)).not.toContain("review-sql");

		const esc = keyEvent("Escape");
		picker.listeners.onKeydownCapture(esc.event);
		expect(esc.event.defaultPrevented).toBe(true);
		expect(picker.open.value).toBe(false);

		picker.listeners.onFocusinCapture();
		expect(picker.open.value).toBe(true);
		picker.listeners.onFocusoutCapture();
		expect(picker.open.value).toBe(false);

		// Backspace at selectionStart=0, selectionEnd=0 removes last chosen chip
		text.value = "";
		textarea.value = "";
		await nextTick();
		textarea.setSelectionRange(0, 0);
		const bs = keyEvent("Backspace");
		picker.listeners.onKeydownCapture(bs.event);
		expect(bs.event.defaultPrevented).toBe(true);
		expect(picker.chosen.value).toEqual([]);

		// Add two skills, remove one, take remaining
		text.value = "$sum";
		textarea.value = "$sum";
		textarea.setSelectionRange(4, 4);
		picker.listeners.onInputCapture();
		await nextTick();
		await picker.choose(skills.value[0]!);
		text.value = "$sql";
		textarea.value = "$sql";
		textarea.setSelectionRange(4, 4);
		picker.listeners.onInputCapture();
		await nextTick();
		await picker.choose(skills.value[1]!);

		picker.remove("summarize");
		expect(picker.chosen.value).toEqual(["sql-query"]);
		expect(picker.take()).toEqual(["sql-query"]);
		expect(picker.chosen.value).toEqual([]);
	});
});
