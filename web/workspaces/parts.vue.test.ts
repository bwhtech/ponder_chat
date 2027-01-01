// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, type VNodeChild } from "vue";
import { closePanel, panelItem, type CitedPage } from "../side-panel/panel";
import type { Citation } from "./cited-places";
import type { WorkspaceSummary } from "./store";

// frappe-ui and its AI elements ship TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string) =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h("div", { "data-stub": name }, slots.default?.()),
		});
	const ToolHeader = vue.defineComponent({
		name: "ToolHeader",
		props: { title: { type: String, default: "" }, state: { type: String, default: "" } },
		setup: (props) => () => vue.h("header", { "data-stub": "ToolHeader", "data-state": props.state }, props.title),
	});
	const Response = vue.defineComponent({
		name: "Response",
		props: { content: { type: String, default: "" } },
		setup: (props) => () => vue.h("article", { "data-stub": "Response" }, props.content),
	});
	// The trigger, the card, and buttons that open and shut it as the pointer would.
	const HoverCard = vue.defineComponent({
		name: "HoverCard",
		props: { open: Boolean },
		emits: ["update:open"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("div", { "data-stub": "HoverCard", "data-open": String(props.open) }, [
					slots.trigger?.(),
					vue.h("button", { type: "button", "data-card-open": "", onClick: () => emit("update:open", true) }),
					vue.h("button", { type: "button", "data-card-shut": "", onClick: () => emit("update:open", false) }),
					slots.default?.(),
				]),
	});
	type Option = { label: string; onClick: () => void; slots?: { prefix?: () => VNodeChild; suffix?: () => VNodeChild } };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => { options: Option[] }[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.default?.(),
					...props.options.flatMap((group) =>
						group.options.map((option) =>
							vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, [option.slots?.prefix?.(), option.label, option.slots?.suffix?.()]),
						),
					),
				]),
	});
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button" }, [props.label, slots.default?.()]),
	});
	return { slotted, ToolHeader, Response, HoverCard, Dropdown, Button };
});

const quoteMarks = vi.hoisted(() => vi.fn<(workspaceId: string, sourceId: string, page: number, quote: string) => Promise<{ x: number; y: number; w: number; h: number }[]>>());

vi.mock("frappe-ui", () => ({ HoverCard: stubs.HoverCard, Dropdown: stubs.Dropdown, Button: stubs.Button }));
vi.mock("frappe-ui-ai-elements", () => ({
	Tool: stubs.slotted("Tool"),
	ToolContent: stubs.slotted("ToolContent"),
	ToolHeader: stubs.ToolHeader,
	Response: stubs.Response,
	getToolName: (part: { type: string }) => part.type.slice(5),
	getToolPhase: (state: string, context: { streaming?: boolean } = {}) => {
		const streaming = context.streaming ?? true;
		if (state === "input-streaming") return streaming ? "preparing" : "stopped";
		if (state === "input-available") return streaming ? "running" : "stopped";
		if (state === "output-error") return "failed";
		return "done";
	},
}));
vi.mock("./documents", async (importOriginal) => ({
	...(await importOriginal<typeof import("./documents")>()),
	fetchQuoteMarks: (workspaceId: string, sourceId: string, page: number, quote: string) => quoteMarks(workspaceId, sourceId, page, quote),
}));

import AskSourcesPart from "./AskSourcesPart.vue";
import SourcePage from "./SourcePage.vue";
import SourceToolPart from "./SourceToolPart.vue";
import { workspaces } from "./store";
import WorkspacePicker from "./WorkspacePicker.vue";
import WorkspaceTitle from "./WorkspaceTitle.vue";

function part(type: string, state: string, extra: Record<string, unknown> = {}): ToolMessagePart {
	return { type: `tool-${type}`, toolCallId: "c1", state, input: {}, ...extra } as unknown as ToolMessagePart;
}

function citation(page: number, quote: string, overrides: Partial<Citation> = {}): Citation {
	return { sourceId: "s1", sourceName: "Handbook.pdf", page, quote, valid: true, evidence: "text", ...overrides };
}

afterEach(() => {
	closePanel();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("SourceToolPart", () => {
	it("titles a search, and lists the pages it found by document", () => {
		const running = mount(SourceToolPart, { props: { part: part("search_sources", "input-available", { input: { query: "tea" } }), streaming: true } });
		expect(running.get("header").text()).toBe("Searching Sources for “tea”");

		const passages = [
			{ sourceName: "Handbook.pdf", page: 4 },
			{ sourceName: "Handbook.pdf", page: 3 },
			{ sourceName: "Notes.pdf", page: 1 },
		];
		const done = mount(SourceToolPart, { props: { part: part("search_sources", "output-available", { output: { passages } }) } });
		expect(done.get("header").text()).toBe("Searched Sources for “”");
		expect(done.text()).toContain("Handbook.pdf · pages 3, 4");
		expect(done.text()).toContain("Notes.pdf · page 1");

		const none = mount(SourceToolPart, { props: { part: part("search_sources", "output-available", { output: {} }) } });
		expect(none.text()).toContain("No passage matched.");
	});

	it("titles a listing and a read, and shows a failure", () => {
		expect(
			mount(SourceToolPart, { props: { part: part("list_sources", "input-streaming"), streaming: true } })
				.get("header")
				.text(),
		).toBe("Listing Sources");
		const listed = mount(SourceToolPart, { props: { part: part("list_sources", "output-available", { output: { sources: [{ name: "A.pdf" }] } }) } });
		expect(listed.get("header").text()).toBe("Listed Sources");
		expect(listed.text()).toContain("A.pdf");

		const read = (input: Record<string, number>, output?: Record<string, string>) =>
			mount(SourceToolPart, { props: { part: part("read_pages", output ? "output-available" : "input-available", { input, output }), streaming: !output } })
				.get("header")
				.text();
		expect(read({})).toBe("Reading pages");
		expect(read({ from: 2 })).toBe("Reading page 2");
		expect(read({ from: 2, to: 2 })).toBe("Reading page 2");
		expect(read({ from: 2, to: 5 }, { sourceName: "Handbook.pdf" })).toBe("Read pages 2–5 of Handbook.pdf");

		for (const tool of ["read_pages", "list_sources", "search_sources"]) {
			const failed = mount(SourceToolPart, { props: { part: part(tool, "output-error", { errorText: "Internal workflow error" }) } });
			expect(failed.text()).toContain("Couldn’t");
			expect(failed.text()).not.toContain("Internal workflow error");
		}
	});
});

describe("AskSourcesPart", () => {
	const answer = {
		found: true,
		text: "The answer.",
		claims: [
			{ text: "a", citations: [citation(3, "q1"), citation(3, "q2"), citation(3, "q3"), citation(3, "q4"), citation(5, "", { evidence: "image" })] },
			{ text: "b", citations: [citation(1, "other", { sourceId: "s2", sourceName: "Notes.pdf" })] },
		],
		keyPages: [{ sourceId: "s1", sourceName: "Handbook.pdf", page: 3 }],
		missing: [],
		correctedFrom: "old",
		workspaceId: "w1",
	};

	it("shows the answer with its cited pages, and opens a page in the panel", async () => {
		const wrapper = mount(AskSourcesPart, { props: { part: part("ask_sources", "output-available", { output: answer }) } });
		expect(wrapper.get("[data-stub=Response]").text()).toBe("The answer.");
		expect(wrapper.find("[data-slot=source-answer-corrected]").exists()).toBe(true);
		const chips = wrapper.findAll("[data-slot=source-citation]");
		expect(chips.map((chip) => chip.attributes("aria-label"))).toEqual([
			"Page 3 of Handbook.pdf, the main page, 4 quotes",
			"Page 5 of Handbook.pdf",
			"Page 1 of Notes.pdf, 1 quote",
		]);
		const cards = wrapper.findAll("[data-slot=source-citation-card]");
		expect(cards[0]?.text()).toContain("1 more on the page.");
		expect(cards[1]?.text()).toContain("Read from the page's picture.");

		// The card opens on hover, and shuts.
		const hover = wrapper.findAll("[data-stub=HoverCard]")[0];
		await hover?.get("[data-card-open]").trigger("click");
		expect(hover?.attributes("data-open")).toBe("true");
		await wrapper.findAll("[data-stub=HoverCard]")[1]?.get("[data-card-shut]").trigger("click");
		expect(wrapper.findAll("[data-stub=HoverCard]")[0]?.attributes("data-open")).toBe("true");
		await hover?.get("[data-card-shut]").trigger("click");
		expect(hover?.attributes("data-open")).toBe("false");

		// A click opens the page; its card stays shut until the pointer comes back to the chip, also when the closing panel focuses it.
		await chips[0]?.trigger("click");
		expect(panelItem.value?.type).toBe("page");
		await hover?.get("[data-card-open]").trigger("click");
		expect(hover?.attributes("data-open")).toBe("false");
		await chips[0]?.trigger("pointerleave");
		await hover?.get("[data-card-open]").trigger("click");
		expect(hover?.attributes("data-open")).toBe("false");
		await chips[1]?.trigger("pointerenter");
		await chips[0]?.trigger("pointerenter");
		await hover?.get("[data-card-open]").trigger("click");
		expect(hover?.attributes("data-open")).toBe("true");
	});

	it("shows the checked answer while the pages are read again, and the text before it", async () => {
		const checking = mount(AskSourcesPart, {
			props: { part: part("ask_sources", "output-available", { preliminary: true, output: { draft: { answer: { ...answer, correctedFrom: null, keyPages: null } } } }) },
		});
		expect(checking.find("[data-slot=source-answer-checking]").exists()).toBe(true);

		const drafting = mount(AskSourcesPart, { props: { part: part("ask_sources", "output-available", { preliminary: true, output: { draft: { text: "So far" } } }) } });
		expect(drafting.find("[data-writing]").text()).toContain("Checking the quotes…");

		const starting = mount(AskSourcesPart, { props: { part: part("ask_sources", "output-available", { preliminary: true, output: undefined }) } });
		expect(starting.get("header").attributes("data-state")).toBe("input-available");
		expect(starting.get("header").text()).toBe("Searching Sources");
	});

	it("says what Sources do not hold, and when searching failed", async () => {
		const missing = mount(AskSourcesPart, {
			props: { part: part("ask_sources", "output-available", { input: { question: " Tea? " }, output: { ...answer, found: false, claims: [], missing: ["tea", "cups"] } }) },
		});
		expect(missing.get("header").text()).toBe("Not in Sources");
		expect(missing.text()).toContain("Tea?");
		expect(missing.text()).toContain("Looked for: tea; cups");

		const failed = mount(AskSourcesPart, {
			props: { part: part("ask_sources", "output-error", { input: { question: "Tea?" }, errorText: "sourceToolStep failed after 3 retries: JSON Parse error" }) },
		});
		expect(failed.text()).toBe("Couldn’t get an answer from Sources.");
		expect(failed.find("button").exists()).toBe(false);

		const odd = mount(AskSourcesPart, { props: { part: part("ask_sources", "output-available", { output: { other: true } }) } });
		expect(odd.get("header").text()).toBe("Searching Sources");
		// A chip of an answer that is gone opens nothing.
		expect(panelItem.value).toBeNull();
	});
});

describe("SourcePage", () => {
	const page = (quotes: string[], number = 2): CitedPage => ({ workspaceId: "w1", sourceId: "s1", sourceName: "Handbook.pdf", page: number, quotes });

	beforeEach(() => {
		quoteMarks.mockReset();
	});

	it("marks each quote, and scrolls the first mark into view once the picture is in", async () => {
		const scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions) => void>();
		HTMLElement.prototype.scrollIntoView = scrollIntoView;
		vi.stubGlobal("matchMedia", () => ({ matches: true }));
		quoteMarks.mockResolvedValueOnce([{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }]).mockRejectedValueOnce(new Error("no mark"));
		const wrapper = mount(SourcePage, { props: { page: page(["one", "two"]) } });
		await flushPromises();
		expect(wrapper.findAll("[data-slot=quote-mark]")).toHaveLength(1);
		expect(scrollIntoView).not.toHaveBeenCalled();
		await wrapper.get("img").trigger("load");
		await flushPromises();
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
		expect(wrapper.findAll("blockquote")).toHaveLength(2);

		await wrapper.get("img").trigger("error");
		expect(wrapper.text()).toContain("This page can't be shown.");
	});

	it.each([
		[503, "Documents can't be reached right now. Try again in a moment.", "Documents can't be reached right now. Try again in a moment."],
		[404, "Not found", "This page can't be shown. The document may have been removed."],
	])("says why the picture did not load (%i)", async (status, answer, shown) => {
		vi.stubGlobal("fetch", async () => Response.json({ error: answer }, { status }));
		const wrapper = mount(SourcePage, { props: { page: page([]) } });
		await wrapper.get("img").trigger("error");
		await vi.waitFor(() => expect(wrapper.text()).toBe(shown));
	});

	it("drops the marks of a page that another citation replaced", async () => {
		let finish: (marks: { x: number; y: number; w: number; h: number }[]) => void = () => undefined;
		quoteMarks.mockReturnValueOnce(new Promise((resolve) => (finish = resolve))).mockResolvedValueOnce([]);
		const wrapper = mount(SourcePage, { props: { page: page(["slow"]) } });
		await wrapper.setProps({ page: page(["fast"], 3) });
		await flushPromises();
		finish([{ x: 0, y: 0, w: 1, h: 1 }]);
		await flushPromises();
		expect(wrapper.findAll("[data-slot=quote-mark]")).toHaveLength(0);
		await wrapper.get("img").trigger("load");
	});

	it("reuses cached quote marks when revisiting the same cited page", async () => {
		quoteMarks.mockResolvedValue([{ x: 0.2, y: 0.3, w: 0.4, h: 0.05 }]);
		const first = mount(SourcePage, { props: { page: page(["cached-quote"], 7) } });
		await flushPromises();
		expect(first.findAll("[data-slot=quote-mark]")).toHaveLength(1);
		first.unmount();

		const second = mount(SourcePage, { props: { page: page(["cached-quote"], 7) } });
		await flushPromises();
		expect(second.findAll("[data-slot=quote-mark]")).toHaveLength(1);
		expect(quoteMarks).toHaveBeenCalledTimes(1);
		second.unmount();
	});
});

describe("WorkspaceTitle", () => {
	it("shows plain text to people who cannot edit", () => {
		const wrapper = mount(WorkspaceTitle, { props: { name: "Research", editable: false } });
		expect(wrapper.get("h1").text()).toBe("Research");
		expect(wrapper.find("button").exists()).toBe(false);
	});

	it("renames on Enter, keeps the name on Escape, and skips an empty or unchanged name", async () => {
		const wrapper = mount(WorkspaceTitle, { props: { name: "Research", editable: true }, attachTo: document.body });
		await wrapper.get("button").trigger("click");
		await nextTick();
		const field = wrapper.get("input");
		await field.setValue("  Plans ");
		await field.trigger("keydown", { key: "Enter", isComposing: true });
		expect(wrapper.find("input").exists()).toBe(true);
		await field.trigger("keydown", { key: "Enter" });
		await flushPromises();
		expect(wrapper.emitted("rename")).toEqual([["Plans"]]);
		expect(document.activeElement).toBe(wrapper.get("button").element);

		await wrapper.get("button").trigger("click");
		await wrapper.get("input").setValue("Other");
		await wrapper.get("input").trigger("keydown", { key: "Escape" });
		await flushPromises();
		expect(wrapper.emitted("rename")).toHaveLength(1);

		// Started from the page's menu; leaving the field with an empty name keeps the old one.
		await (wrapper.vm as unknown as { start: () => Promise<void> }).start();
		await flushPromises();
		await wrapper.get("input").setValue("   ");
		await wrapper.get("input").trigger("blur");
		expect(wrapper.emitted("rename")).toHaveLength(1);
		wrapper.unmount();
	});
});

describe("WorkspacePicker", () => {
	it("chooses a workspace, or none", async () => {
		workspaces.value = [{ id: "w1", slug: "research", name: "Research", access: "owner", orgAccess: "none" } as unknown as WorkspaceSummary];
		const wrapper = mount(WorkspacePicker, { props: { modelValue: null, "onUpdate:modelValue": (value: string | null) => wrapper.setProps({ modelValue: value }) } });
		expect(wrapper.get("[data-option='No workspace']").find(".lucide-check").exists()).toBe(true);
		await wrapper.get("[data-option=Research]").trigger("click");
		expect(wrapper.props("modelValue")).toBe("w1");
		expect(wrapper.get("[data-option=Research]").find(".lucide-check").exists()).toBe(true);
		await wrapper.get("[data-option='No workspace']").trigger("click");
		expect(wrapper.props("modelValue")).toBeNull();
		workspaces.value = [];
	});
});
