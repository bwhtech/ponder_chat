// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { closePanel, panelItem, viewFile, type Artifact } from "../side-panel/panel";
import ArtifactPart from "./ArtifactPart.vue";
import DocumentView from "./DocumentView.vue";
import HtmlView from "./HtmlView.vue";
import PresentMode from "./PresentMode.vue";
import SlidesView from "./SlidesView.vue";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h(tag, { "data-stub": name }, slots.default?.()),
		});
	const Response = vue.defineComponent({
		name: "Response",
		props: { content: { type: String, default: "" } },
		setup: (props) => () => vue.h("article", { "data-stub": "Response" }, props.content),
	});
	return {
		Skeleton: slotted("Skeleton"),
		Shimmer: slotted("Shimmer", "span"),
		CodeBlockContent: slotted("CodeBlockContent", "pre"),
		Response,
	};
});

vi.mock("frappe-ui", () => ({ Skeleton: stubs.Skeleton }));
vi.mock("frappe-ui-ai-elements", () => ({
	Shimmer: stubs.Shimmer,
	CodeBlockContent: stubs.CodeBlockContent,
	Response: stubs.Response,
	getToolPhase: (state: string, context: { streaming?: boolean } = {}) => {
		const streaming = context.streaming ?? true;
		if (state === "input-streaming") return streaming ? "preparing" : "stopped";
		if (state === "output-available") return "done";
		if (state === "output-error") return "failed";
		return state;
	},
}));

const DECK = "<section><h1>One</h1></section><section><h2>Two</h2></section><section><h2>Three</h2></section>";

function deck(overrides: Partial<Artifact> = {}): Artifact {
	return { id: "a1", kind: "slides", title: "Deck", content: DECK, writing: false, ...overrides };
}

function key(name: string, target: EventTarget = window) {
	const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
	target.dispatchEvent(event);
	return event;
}

function counter() {
	return document.body.querySelector("[aria-live=polite]")?.textContent?.trim();
}

afterEach(() => {
	document.body.innerHTML = "";
	closePanel();
});

describe("PresentMode", () => {
	let fullscreen: Element | null = null;
	let requestFullscreen: ReturnType<typeof vi.fn<() => Promise<void>>>;
	let exitFullscreen: ReturnType<typeof vi.fn<() => Promise<void>>>;

	beforeEach(() => {
		fullscreen = null;
		vi.useFakeTimers();
		Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
		exitFullscreen = vi.fn(() => {
			fullscreen = null;
			return Promise.resolve();
		});
		Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFullscreen });
		const setFullscreen = (el: Element) => {
			fullscreen = el;
		};
		requestFullscreen = vi.fn(function (this: Element) {
			setFullscreen(this);
			return Promise.resolve();
		});
		Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: requestFullscreen });
	});

	afterEach(() => {
		vi.useRealTimers();
		Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
	});

	it("moves between slides with keys, clicks and buttons, and hides its controls when idle", async () => {
		const wrapper = mount(PresentMode, { props: { artifact: deck() }, attachTo: document.body });
		await flushPromises();
		expect(requestFullscreen).toHaveBeenCalled();
		const dialog = document.body.querySelector<HTMLElement>("[data-slot=present-mode]");
		expect(dialog?.getAttribute("aria-label")).toBe("Deck, slide 1 of 3");
		expect(counter()).toBe("1 / 3");

		expect(key("ArrowRight").defaultPrevented).toBe(true);
		await nextTick();
		expect(counter()).toBe("2 / 3");
		key("End");
		await nextTick();
		expect(counter()).toBe("3 / 3");
		key(" ");
		await nextTick();
		expect(counter()).toBe("3 / 3");
		key("PageUp");
		await nextTick();
		expect(counter()).toBe("2 / 3");
		key("Home");
		await nextTick();
		expect(counter()).toBe("1 / 3");
		key("Backspace");
		await nextTick();
		expect(counter()).toBe("1 / 3");
		// A key the slides do not own passes through.
		expect(key("a").defaultPrevented).toBe(false);

		// A click on the right goes on; on the left third goes back.
		dialog?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: innerWidth - 10 }));
		await nextTick();
		expect(counter()).toBe("2 / 3");
		dialog?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 1 }));
		await nextTick();
		expect(counter()).toBe("1 / 3");

		const buttons = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".present-button"));
		buttons[1]?.click();
		await nextTick();
		expect(counter()).toBe("2 / 3");
		buttons[0]?.click();
		await nextTick();
		expect(counter()).toBe("1 / 3");

		// The controls fade after two seconds, and come back when the pointer moves.
		vi.advanceTimersByTime(2100);
		await nextTick();
		expect(dialog?.classList.contains("cursor-none")).toBe(true);
		dialog?.dispatchEvent(new Event("pointermove"));
		await nextTick();
		expect(dialog?.classList.contains("cursor-none")).toBe(false);

		window.dispatchEvent(new Event("resize"));
		await nextTick();

		// Escape leaves full screen first; leaving full screen closes present mode.
		key("Escape");
		expect(exitFullscreen).toHaveBeenCalledTimes(1);
		document.dispatchEvent(new Event("fullscreenchange"));
		expect(wrapper.emitted("close")).toHaveLength(1);
		wrapper.unmount();
	});

	it("closes straight away without full screen, and leaves full screen when unmounted", async () => {
		Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
		const wrapper = mount(PresentMode, { props: { artifact: deck() }, attachTo: document.body });
		await flushPromises();
		document.body.querySelector<HTMLButtonElement>("[aria-label='Leave present mode']")?.click();
		expect(wrapper.emitted("close")).toHaveLength(1);
		// Full screen that is still on when it goes is left.
		fullscreen = document.body;
		wrapper.unmount();
		expect(exitFullscreen).toHaveBeenCalled();
	});

	it("ignores a refused full screen request", async () => {
		Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
			configurable: true,
			value: () => Promise.reject(new Error("denied")),
		});
		const wrapper = mount(PresentMode, { props: { artifact: deck() }, attachTo: document.body });
		await flushPromises();
		document.dispatchEvent(new Event("fullscreenchange"));
		expect(wrapper.emitted("close")).toBeUndefined();
		wrapper.unmount();
	});
});

describe("SlidesView", () => {
	type Observed = (entries: { contentRect: { width: number } }[]) => void;
	let observed: Observed | undefined;
	const disconnect = vi.fn<() => void>();

	beforeEach(() => {
		observed = undefined;
		disconnect.mockReset();
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: Observed) {
					observed = callback;
				}
				observe() {}
				disconnect() {
					disconnect();
				}
			},
		);
	});

	afterEach(() => vi.unstubAllGlobals());

	it("scales the deck to the column's width", async () => {
		const wrapper = mount(SlidesView, { props: { artifact: deck() } });
		expect(wrapper.find("iframe").exists()).toBe(false);
		observed?.([{ contentRect: { width: 640 } }]);
		await nextTick();
		const frame = wrapper.find("iframe");
		expect(frame.attributes("title")).toBe("Deck");
		expect(frame.attributes("style")).toContain("scale(0.5)");
		observed?.([]);
		await nextTick();
		expect(wrapper.find("iframe").exists()).toBe(false);
		wrapper.unmount();
		expect(disconnect).toHaveBeenCalled();
	});

	it("shows the slide on its way while written, and says when a deck is empty", async () => {
		const writing = mount(SlidesView, {
			props: { artifact: deck({ writing: true, content: "<section><h1>One</h1></section><section><h2>Tw" }) },
		});
		expect(writing.text()).toContain("slide");
		const empty = mount(SlidesView, { props: { artifact: deck({ content: "" }) } });
		expect(empty.text()).toContain("This deck has no slides.");
	});
});

describe("HtmlView", () => {
	it("runs the page, or shows its code while written or asked, throttling updates while streaming", async () => {
		vi.useFakeTimers();
		try {
			const artifact: Artifact = { id: "h", kind: "html", title: "Page", content: "<p>Hi</p>", writing: false };
			const preview = mount(HtmlView, { props: { artifact, view: "preview" }, global: { stubs: { CodeBlockContent: true } } });
			expect(preview.find("iframe").exists()).toBe(true);

			const writing = mount(HtmlView, {
				props: { artifact: { ...artifact, content: "<p>A", writing: true }, view: "preview" },
			});
			expect(writing.find("iframe").exists()).toBe(false);
			expect(writing.find("[data-slot=code-block]").exists()).toBe(true);
			expect(writing.find("[data-stub=CodeBlockContent]").attributes("code")).toBe("<p>A");

			await writing.setProps({ artifact: { ...artifact, content: "<p>AB</p>", writing: true } });
			expect(writing.find("[data-stub=CodeBlockContent]").attributes("code")).toBe("<p>A");
			vi.advanceTimersByTime(200);
			await nextTick();
			expect(writing.find("[data-stub=CodeBlockContent]").attributes("code")).toBe("<p>AB</p>");

			await writing.setProps({ artifact: { ...artifact, content: "<p>ABC</p>", writing: false }, view: "code" });
			expect(writing.find("[data-stub=CodeBlockContent]").attributes("code")).toBe("<p>ABC</p>");
			writing.unmount();
			preview.unmount();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("ArtifactPart", () => {
	function part(overrides: Partial<ToolMessagePart> = {}): ToolMessagePart {
		return {
			type: "tool-write_artifact",
			toolCallId: "call-1",
			state: "output-available",
			input: { id: "a1", kind: "slides", title: "Deck", content: DECK },
			...overrides,
		} as ToolMessagePart;
	}

	it("opens its artifact when clicked, and not when it failed", async () => {
		const wrapper = mount(ArtifactPart, { props: { part: part() } });
		expect(wrapper.text()).toContain("3 slides");
		await wrapper.get("button").trigger("click");
		expect(panelItem.value?.key).toBe("artifact:call-1");

		const failed = mount(ArtifactPart, { props: { part: part({ toolCallId: "call-2", state: "output-error" }) } });
		expect(failed.text()).toContain("Could not be written");
		await failed.get("button").trigger("click");
		expect(panelItem.value?.key).toBe("artifact:call-1");
	});

	it("opens a version as the reply starts writing it, unless a file is open", async () => {
		vi.stubGlobal("matchMedia", () => ({ matches: false }));
		viewFile({ url: "/f", name: "f.txt", mediaType: "text/plain" });
		const writing = { state: "input-streaming", input: { id: "a2", kind: "document", title: " ", content: "# Hi" } } as const;
		mount(ArtifactPart, { props: { part: part({ toolCallId: "call-3", ...writing }), streaming: true } });
		expect(panelItem.value?.type).toBe("file");
		closePanel();
		mount(ArtifactPart, { props: { part: part({ toolCallId: "call-4", ...writing }), streaming: true } });
		expect(panelItem.value).toBeNull();
		vi.unstubAllGlobals();
	});

	it("opens on a wide screen, and moves an open artifact to the new version", () => {
		vi.stubGlobal("matchMedia", () => ({ matches: true }));
		const input = { id: "a3", kind: "nonsense", title: "Notes", content: "# Hi" };
		mount(ArtifactPart, { props: { part: part({ toolCallId: "call-5", state: "input-streaming", input }), streaming: true } });
		expect(panelItem.value?.key).toBe("artifact:call-5");
		vi.stubGlobal("matchMedia", () => ({ matches: false }));
		const card = mount(ArtifactPart, { props: { part: part({ toolCallId: "call-6", state: "input-streaming", input }), streaming: true } });
		expect(panelItem.value?.key).toBe("artifact:call-6");
		expect(card.find("[data-slot=artifact-steps]").exists()).toBe(true);
		vi.unstubAllGlobals();
	});
});

describe("DocumentView", () => {
	it("draws the Markdown in a page column", () => {
		const artifact: Artifact = { id: "d", kind: "document", title: "Doc", content: "# Title", writing: false };
		expect(mount(DocumentView, { props: { artifact } }).get("[data-stub=Response]").text()).toBe("# Title");
	});
});
