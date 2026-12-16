// @vitest-environment happy-dom
import { type DOMWrapper, mount, type VueWrapper } from "@vue/test-utils";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, reactive } from "vue";

type Visibility = { currentAnchorId: string | null; visibleMessageIds: string[] };

/** The scroller the rail talks to: where the reader is, and a log of what the rail asked of it. */
const scroller = vi.hoisted(() => ({
	visibility: undefined as Visibility | undefined,
	log: undefined as string[] | undefined,
}));

vi.mock("frappe-ui-ai-elements", () => ({
	useMessageScroller: () => ({
		scrollToMessage: (id: string, options: { align: string; scrollMargin: number }) => scroller.log?.push(`scroll:${id}:${options.align}:${options.scrollMargin}`),
	}),
	useMessageScrollerVisibility: () => scroller.visibility,
}));

import PromptRail from "./PromptRail.vue";

const user = (id: string, value: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: value }] });
const assistant = (id: string, value: string): UIMessage => ({ id, role: "assistant", parts: [{ type: "text", text: value }] });

/** Four turns: u1..u4, each answered by a1..a4. */
function chat(count = 4) {
	return Array.from({ length: count }, (_, index) => [user(`u${index + 1}`, `Question ${index + 1}`), assistant(`a${index + 1}`, `**Answer** ${index + 1}`)]).flat();
}

/** The rail's strip is 200px tall from y=100: with four marks, a mark every 66.7px. */
const RECT = { top: 100, height: 200, bottom: 300, left: 0, right: 24, width: 24, x: 0, y: 100 };

class FakeResizeObserver {
	static last: FakeResizeObserver | undefined;
	observed: Element[] = [];
	disconnected = false;
	constructor(readonly callback: () => void) {
		FakeResizeObserver.last = this;
	}
	observe(element: Element) {
		this.observed.push(element);
	}
	disconnect() {
		this.disconnected = true;
	}
	unobserve() {}
}

let width = 1280;
let frames: FrameRequestCallback[] = [];
let wrapper: VueWrapper | undefined;

beforeEach(() => {
	width = 1280;
	frames = [];
	FakeResizeObserver.last = undefined;
	scroller.visibility = reactive<Visibility>({ currentAnchorId: null, visibleMessageIds: [] });
	scroller.log = reactive<string[]>([]);
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ ...RECT, toJSON: () => RECT }));
});

afterEach(() => {
	wrapper?.unmount();
	wrapper = undefined;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

/** Mounts the rail, and waits for it to measure the room beside the chat. */
async function render(messages: UIMessage[] = chat(), reveal: (id: string) => boolean = () => false) {
	wrapper = mount(PromptRail, { props: { messages, reveal }, attachTo: document.body });
	await nextTick();
	return wrapper.find("[data-slot='prompt-rail']");
}

type Rail = DOMWrapper<Element>;

const marks = (rail: Rail) => rail.findAll("[data-slot='prompt-rail-mark']");
const activeMarks = (rail: Rail) => marks(rail).flatMap((mark, index) => (mark.attributes("data-active") === undefined ? [] : [index]));
const inViewMarks = (rail: Rail) => marks(rail).flatMap((mark, index) => (mark.attributes("data-in-view") === undefined ? [] : [index]));
const preview = (rail: Rail) => rail.find("[data-slot='prompt-rail-preview']");
const button = (rail: Rail) => rail.find("button");
/** The clientY of mark `index` of four. */
const markY = (index: number) => RECT.top + (index / 3) * RECT.height;

async function flushFrames() {
	while (frames.length) {
		const due = frames;
		frames = [];
		for (const callback of due) callback(0);
		await nextTick();
	}
}

describe("PromptRail", () => {
	it("draws a mark for each message the person sent", async () => {
		const rail = await render();
		expect(rail.find("nav").attributes("aria-label")).toBe("Your messages");
		expect(marks(rail)).toHaveLength(4);
		expect(button(rail).attributes("aria-label")).toBe("Go to one of your 4 messages");
	});

	it("hides below three messages from the person, and shows once there are three", async () => {
		const rail = await render(chat(2));
		expect(marks(rail)).toHaveLength(0);
		// No empty landmark either.
		expect(rail.find("nav").exists()).toBe(false);

		await wrapper?.setProps({ messages: chat(3) });
		expect(marks(rail)).toHaveLength(3);
	});

	it("hides when there is no room beside the chat column, and follows the area's width", async () => {
		width = 800;
		const rail = await render();
		expect(marks(rail)).toHaveLength(0);

		width = 1024;
		FakeResizeObserver.last?.callback();
		await nextTick();
		expect(marks(rail)).toHaveLength(4);

		width = 600;
		FakeResizeObserver.last?.callback();
		await nextTick();
		expect(marks(rail)).toHaveLength(0);
	});

	it("watches the chat area's size until it unmounts", async () => {
		const rail = await render();
		const observer = FakeResizeObserver.last;
		expect(observer?.observed).toEqual([rail.element.parentElement]);
		wrapper?.unmount();
		wrapper = undefined;
		expect(observer?.disconnected).toBe(true);
	});

	it("darkens the marks of turns on screen, the reply's included", async () => {
		const rail = await render();
		expect(inViewMarks(rail)).toEqual([]);

		scroller.visibility!.visibleMessageIds = ["a2", "u3"];
		await nextTick();
		expect(inViewMarks(rail)).toEqual([1, 2]);

		scroller.visibility!.visibleMessageIds = ["a4"];
		await nextTick();
		expect(inViewMarks(rail)).toEqual([3]);
	});

	it("previews the hovered turn: the message, then the reply without its Markdown", async () => {
		const rail = await render([
			user("u1", "First"),
			assistant("a1", "One"),
			user("u2", "What is **Vue**?\nTell me."),
			assistant("a2", "Let me check."),
			assistant("a3", "## Vue\n\nA **framework** for `UIs`, see [docs](https://vuejs.org)."),
			user("u3", "Third"),
		]);
		expect(preview(rail).exists()).toBe(false);

		await button(rail).trigger("mousemove", { clientY: 200 });
		expect(activeMarks(rail)).toEqual([1]);
		const card = preview(rail);
		const [prompt, reply] = card.findAll("p");
		expect(prompt?.text()).toBe("What is Vue? Tell me.");
		expect(reply?.text()).toBe("Vue A framework for UIs, see docs.");
		expect(button(rail).attributes("aria-label")).toBe("Go to “What is Vue? Tell me.”");

		await button(rail).trigger("mouseleave");
		expect(preview(rail).exists()).toBe(false);
		expect(activeMarks(rail)).toEqual([]);
	});

	it("leaves out the reply while there is none, and names a message with no text", async () => {
		const rail = await render([user("u1", "First"), assistant("a1", "One"), user("u2", "Second"), { id: "u3", role: "user", parts: [{ type: "step-start" }] }]);
		await button(rail).trigger("mousemove", { clientY: 300 });
		const paragraphs = preview(rail).findAll("p");
		expect(paragraphs.map((paragraph) => paragraph.text())).toEqual(["Your message"]);
	});

	it("names attached files when the message has no text", async () => {
		const rail = await render([
			user("u1", "First"),
			user("u2", "Second"),
			{ id: "u3", role: "user", parts: [{ type: "file", mediaType: "application/pdf", url: "blob:x", filename: "report.pdf" }] },
		]);
		await button(rail).trigger("mousemove", { clientY: 300 });
		expect(preview(rail).find("p").text()).toBe("report.pdf");
	});

	it("lines the first and last previews up with their mark's edge, and centres the rest", async () => {
		const rail = await render();
		const placed = async (y: number) => {
			await button(rail).trigger("mousemove", { clientY: y });
			const style = preview(rail).attributes("style");
			return { top: Math.round(Number(style?.match(/top: ([\d.]+)%/)?.[1])), shift: style?.match(/translateY\(([-\d%]+)\)/)?.[1] };
		};
		expect(await placed(markY(0))).toEqual({ top: 0, shift: "0%" });
		expect(await placed(markY(1))).toEqual({ top: 33, shift: "-50%" });
		expect(await placed(markY(3))).toEqual({ top: 100, shift: "-100%" });
	});

	it("scrolls to the clicked turn's message", async () => {
		const reveal = (id: string) => {
			scroller.log?.push(`reveal:${id}`);
			return false;
		};
		const rail = await render(chat(), reveal);
		await button(rail).trigger("click", { clientY: markY(2), detail: 1 });
		await nextTick();
		expect(scroller.log).toEqual(["reveal:u3", "scroll:u3:start:16"]);
	});

	it("keeps the pointer's focus off the rail on press", async () => {
		const rail = await render();
		const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		button(rail).element.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(true);
	});

	it("renders an older message first, and scrolls only after the scroller holds its place", async () => {
		const reveal = (id: string) => {
			scroller.log?.push(`reveal:${id}`);
			return true;
		};
		const rail = await render(chat(), reveal);
		await button(rail).trigger("click", { clientY: markY(0), detail: 1 });
		await nextTick();
		expect(scroller.log).toEqual(["reveal:u1"]);

		// Two frames are not enough: the scroller holds its place in the frame after its
		// ResizeObserver runs, and an instant jump before that is undone.
		for (let frame = 0; frame < 2; frame++) {
			for (const callback of frames.splice(0)) callback(0);
			await nextTick();
		}
		expect(scroller.log).toEqual(["reveal:u1"]);

		await flushFrames();
		await nextTick();
		expect(scroller.log).toEqual(["reveal:u1", "scroll:u1:start:16"]);
	});

	it("goes to the message its label names on a click without a pointer (keyboard, screen reader)", async () => {
		const reveal = (id: string) => {
			scroller.log?.push(`reveal:${id}`);
			return false;
		};
		scroller.visibility!.currentAnchorId = "u3";
		const rail = await render(chat(), reveal);
		await button(rail).trigger("focus");
		await button(rail).trigger("keydown", { key: "ArrowUp" });
		expect(button(rail).attributes("aria-label")).toBe("Go to “Question 2”");

		// A screen reader's click lands at the button's middle, or at 0: not on a mark.
		await button(rail).trigger("click", { clientY: 0, detail: 0 });
		await nextTick();
		expect(scroller.log).toEqual(["reveal:u2", "scroll:u2:start:16"]);
	});

	it("previews nothing while a text selection is dragged across, but scrubs on a drag that began on it", async () => {
		const rail = await render();
		await button(rail).trigger("mousemove", { clientY: markY(1), buttons: 1 });
		expect(preview(rail).exists()).toBe(false);

		await button(rail).trigger("mousedown");
		await button(rail).trigger("mousemove", { clientY: markY(1), buttons: 1 });
		expect(activeMarks(rail)).toEqual([1]);

		window.dispatchEvent(new MouseEvent("mouseup"));
		await button(rail).trigger("mouseleave");
		await button(rail).trigger("mousemove", { clientY: markY(2), buttons: 1 });
		expect(preview(rail).exists()).toBe(false);
	});

	it("scrolls the chat under it with the wheel", async () => {
		const rail = await render();
		// In the chat the rail sits beside the scroller's viewport, in <Conversation>.
		const viewport = document.createElement("div");
		viewport.dataset.slot = "message-scroller-viewport";
		rail.element.parentElement?.append(viewport);
		const wheels: number[] = [];
		const scrolled: number[] = [];
		viewport.addEventListener("wheel", (event) => wheels.push(event.deltaY));
		viewport.scrollBy = ((options: ScrollToOptions) => scrolled.push(options.top ?? 0)) as typeof viewport.scrollBy;
		const nav = rail.get("nav");

		const lines = new WheelEvent("wheel", { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE, bubbles: true, cancelable: true });
		nav.element.dispatchEvent(lines);
		expect(lines.defaultPrevented).toBe(true);
		const pixels = new WheelEvent("wheel", { deltaY: -40, bubbles: true, cancelable: true });
		nav.element.dispatchEvent(pixels);
		// The scroller hears the wheel too: an upward one stops it following a reply.
		expect(wheels).toEqual([3, -40]);
		expect(scrolled).toEqual([48, -40]);
	});

	it("starts keyboard focus at the first turn on screen when no turn is anchored", async () => {
		scroller.visibility!.currentAnchorId = null;
		scroller.visibility!.visibleMessageIds = ["a2", "u3"];
		const rail = await render();
		await button(rail).trigger("focus");
		expect(activeMarks(rail)).toEqual([1]);
	});

	describe("keyboard", () => {
		it("starts at the turn being read, and moves with the arrows, Home and End", async () => {
			scroller.visibility!.currentAnchorId = "u2";
			const rail = await render();
			const key = (name: string) => button(rail).trigger("keydown", { key: name });

			await button(rail).trigger("focus");
			expect(activeMarks(rail)).toEqual([1]);
			expect(preview(rail).find("p").text()).toBe("Question 2");

			await key("ArrowDown");
			expect(activeMarks(rail)).toEqual([2]);
			await key("ArrowUp");
			await key("ArrowUp");
			expect(activeMarks(rail)).toEqual([0]);
			await key("ArrowUp");
			expect(activeMarks(rail)).toEqual([0]);
			await key("End");
			expect(activeMarks(rail)).toEqual([3]);
			await key("ArrowDown");
			expect(activeMarks(rail)).toEqual([3]);
			await key("Home");
			expect(activeMarks(rail)).toEqual([0]);
			await key("Tab");
			expect(activeMarks(rail)).toEqual([0]);

			await button(rail).trigger("blur");
			expect(activeMarks(rail)).toEqual([]);
		});

		it("starts at the last turn when the turn being read is not on the rail", async () => {
			scroller.visibility!.currentAnchorId = "a2";
			const rail = await render();
			await button(rail).trigger("focus");
			expect(activeMarks(rail)).toEqual([3]);
		});

		it("moves from the turn being read when an arrow comes before any mark is active", async () => {
			scroller.visibility!.currentAnchorId = "u3";
			const rail = await render();
			await button(rail).trigger("keydown", { key: "ArrowUp" });
			expect(activeMarks(rail)).toEqual([1]);
		});

		it("goes to the active turn on Enter or Space, and closes the preview on Escape", async () => {
			const rail = await render();
			await button(rail).trigger("focus");
			await button(rail).trigger("keydown", { key: "Home" });
			const enter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
			button(rail).element.dispatchEvent(enter);
			await nextTick();
			expect(enter.defaultPrevented).toBe(true);
			expect(scroller.log).toEqual(["scroll:u1:start:16"]);

			await button(rail).trigger("keydown", { key: "ArrowDown" });
			await button(rail).trigger("keydown", { key: " " });
			await nextTick();
			expect(scroller.log).toEqual(["scroll:u1:start:16", "scroll:u2:start:16"]);

			// Escape closes the preview and stops there, so an open side panel stays (SidePanel.vue).
			const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
			button(rail).element.dispatchEvent(escape);
			await nextTick();
			expect(escape.defaultPrevented).toBe(true);
			expect(preview(rail).exists()).toBe(false);
			expect(activeMarks(rail)).toEqual([]);
			// With the preview closed, the next Escape goes on to the side panel.
			const again = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
			button(rail).element.dispatchEvent(again);
			expect(again.defaultPrevented).toBe(false);

			// With no mark active, Enter goes nowhere.
			await button(rail).trigger("keydown", { key: "Enter" });
			await nextTick();
			expect(scroller.log).toEqual(["scroll:u1:start:16", "scroll:u2:start:16"]);
		});
	});
});
