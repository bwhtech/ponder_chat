// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Skeleton = vue.defineComponent({ name: "Skeleton", setup: () => () => vue.h("div", { "data-stub": "Skeleton" }) });
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" } },
		emits: ["click"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button", onClick: () => emit("click") }, props.label),
	});
	const Response = vue.defineComponent({
		name: "Response",
		props: { content: { type: String, default: "" } },
		setup: (props) => () => vue.h("article", { "data-stub": "Response" }, props.content),
	});
	return { Skeleton, Button, Response };
});

type Viewport = { width: number; height: number };
type FakePage = { getViewport: (options: { scale: number }) => Viewport; render: () => { promise: Promise<void>; cancel: () => void } };

/** pdf.js as the viewer uses it: a document whose pages draw, or fail, as each test says. */
const pdf = vi.hoisted(() => ({
	numPages: 2,
	failLoad: false,
	failDraws: 0,
	destroy: vi.fn<() => Promise<void>>(),
	load: null as Promise<void> | null,
	renderHook: null as (() => { promise: Promise<void>; cancel: () => void }) | null,
}));

vi.mock("frappe-ui", () => ({ Skeleton: stubs.Skeleton, Button: stubs.Button }));
vi.mock("frappe-ui-ai-elements", () => ({ Response: stubs.Response }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/pdf.worker.js" }));
vi.mock("pdfjs-dist", () => {
	const page: FakePage = {
		getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
		render: () => (pdf.renderHook ? pdf.renderHook() : { promise: pdf.failDraws-- > 0 ? Promise.reject(new Error("draw")) : Promise.resolve(), cancel: () => undefined }),
	};
	const document = { numPages: 0, getPage: () => Promise.resolve(page) };
	return {
		GlobalWorkerOptions: { workerSrc: "" },
		getDocument: () => ({
			promise: (pdf.load ?? Promise.resolve()).then(() => {
				if (pdf.failLoad) throw new Error("bad pdf");
				document.numPages = pdf.numPages;
				return document;
			}),
			destroy: () => pdf.destroy(),
		}),
	};
});

import { DOCUMENT_TYPES } from "../../shared/document-types";
import DocumentPages from "./DocumentPages.vue";
import PdfPages from "./PdfPages.vue";
import TableView from "./TableView.vue";
import TextView from "./TextView.vue";

function respond(body: string, ok = true) {
	vi.stubGlobal("fetch", vi.fn<() => Promise<Response>>().mockResolvedValue(new Response(body, { status: ok ? 200 : 404 })));
}

afterEach(() => vi.unstubAllGlobals());

describe("TextView", () => {
	it("shows Markdown as a reply, JSON indented, and other text as it is", async () => {
		respond("# Title");
		const markdown = mount(TextView, { props: { url: "/a.md", name: "a.md", mediaType: "text/plain" } });
		expect(markdown.find("[aria-busy=true]").exists()).toBe(true);
		await flushPromises();
		expect(markdown.get("[data-stub=Response]").text()).toBe("# Title");

		respond('{"a":1}');
		const json = mount(TextView, { props: { url: "/a.json", name: "a.json", mediaType: "application/json" } });
		await flushPromises();
		expect(json.get("pre").text()).toBe('{\n  "a": 1\n}');

		respond("{not json");
		const broken = mount(TextView, { props: { url: "/b", name: "b.JSON", mediaType: "text/plain" } });
		await flushPromises();
		expect(broken.get("pre").text()).toBe("{not json");

		respond("plain words");
		const plain = mount(TextView, { props: { url: "/c", name: "c.txt", mediaType: "text/plain" } });
		await flushPromises();
		expect(plain.get("pre").text()).toBe("plain words");
	});

	it("says when a file is empty or could not be fetched", async () => {
		respond("   ");
		const empty = mount(TextView, { props: { url: "/e", name: "e.txt", mediaType: "text/plain" } });
		await flushPromises();
		expect(empty.text()).toContain("This file is empty.");

		respond("", false);
		const failed = mount(TextView, { props: { url: "/f", name: "f.txt", mediaType: "text/plain" } });
		await flushPromises();
		expect(failed.text()).toContain("This file could not be shown.");
		expect(failed.get("a").attributes("download")).toBe("f.txt");
	});
});

describe("TableView", () => {
	it("draws the rows under a header, and counts them", async () => {
		respond("name,count\nTea,3\nCoffee,10\n");
		const wrapper = mount(TableView, { props: { url: "/t.csv", name: "t.csv", mediaType: "text/csv" } });
		await flushPromises();
		expect(wrapper.emitted("rows")).toEqual([[2]]);
		expect(wrapper.findAll("th").map((cell) => cell.text())).toEqual(["", "name", "count"]);
		expect(wrapper.findAll("tbody tr")).toHaveLength(2);
		expect(wrapper.findAll("th")[2]?.classes()).toContain("text-right");
	});

	it("says how many rows it left out and virtualizes large tables on scroll", async () => {
		respond(["n", ...Array.from({ length: 2100 }, (_, index) => `row-${index + 1}`)].join("\n"));
		const wrapper = mount(TableView, { props: { url: "/t.csv", name: "t.csv", mediaType: "text/csv" } });
		await flushPromises();
		expect(wrapper.text()).toContain("Showing the first 2,000 rows of 2,100");
		const initialRows = wrapper.findAll("tbody tr:not([data-slot=table-spacer])");
		expect(initialRows.length).toBeGreaterThan(20);
		expect(initialRows.length).toBeLessThanOrEqual(65);
		expect(wrapper.text()).toContain("row-1");
		expect(wrapper.text()).not.toContain("row-1000");

		const scroller = wrapper.get("[data-slot=table-scroller]");
		Object.defineProperty(scroller.element, "scrollTop", { configurable: true, value: 1000 * 33 });
		await scroller.trigger("scroll");
		expect(wrapper.text()).toContain("row-1001");
		expect(wrapper.text()).not.toContain("row-1\n");
	});

	it("says when a file is empty or could not be fetched", async () => {
		respond("");
		const empty = mount(TableView, { props: { url: "/e.csv", name: "e.csv", mediaType: "text/csv" } });
		await flushPromises();
		expect(empty.text()).toContain("This file is empty.");

		respond("", false);
		const failed = mount(TableView, { props: { url: "/f.csv", name: "f.csv", mediaType: "text/csv" } });
		await flushPromises();
		expect(failed.text()).toContain("This file could not be shown.");
	});
});

describe("PdfPages", () => {
	type Watch = (entries: { isIntersecting: boolean; target: Element }[]) => void;
	let onVisible: Watch | undefined;
	const observe = vi.fn<(element: Element) => void>();

	beforeEach(() => {
		Object.assign(pdf, { numPages: 2, failLoad: false, failDraws: 0, load: null, renderHook: null });
		pdf.destroy.mockReset().mockResolvedValue(undefined);
		observe.mockReset();
		onVisible = undefined;
		vi.stubGlobal(
			"IntersectionObserver",
			class {
				constructor(callback: Watch) {
					onVisible = callback;
				}
				observe(element: Element) {
					observe(element);
				}
				unobserve() {}
				disconnect() {}
			},
		);
	});

	it("lays out every page, and draws one as it comes near the screen", async () => {
		const wrapper = mount(PdfPages, { props: { url: "/a.pdf", name: "a.pdf" } });
		expect(wrapper.find("[data-stub=Skeleton]").exists()).toBe(true);
		await flushPromises();
		const [first, second] = wrapper.findAll("[data-page]").map((page) => page.element);
		expect(first && second).toBeTruthy();
		expect(observe).toHaveBeenCalledTimes(2);
		if (!first || !second) return;

		onVisible?.([
			{ isIntersecting: false, target: second },
			{ isIntersecting: true, target: first },
			{ isIntersecting: true, target: first },
		]);
		await flushPromises();
		expect(wrapper.findAll("[data-page]")[0]?.find("[data-stub=Skeleton]").exists()).toBe(false);
		// A drawn page is not drawn again.
		onVisible?.([{ isIntersecting: true, target: first }]);
		await flushPromises();
		wrapper.unmount();
		expect(pdf.destroy).toHaveBeenCalled();
	});

	it("tries a page that failed once more, then says it could not be shown", async () => {
		pdf.failDraws = 2;
		const wrapper = mount(PdfPages, { props: { url: "/a.pdf", name: "a.pdf" } });
		await flushPromises();
		const [first] = wrapper.findAll("[data-page]").map((page) => page.element);
		if (!first) throw new Error("no page");
		onVisible?.([{ isIntersecting: true, target: first }]);
		await flushPromises();
		expect(observe).toHaveBeenCalledTimes(3);
		onVisible?.([{ isIntersecting: true, target: first }]);
		await flushPromises();
		expect(wrapper.text()).toContain("Page 1 could not be shown.");
		// A failed page is not tried again.
		onVisible?.([{ isIntersecting: true, target: first }]);
		await flushPromises();
	});

	it("draws nothing for an element with no canvas, or a page it does not know", async () => {
		const wrapper = mount(PdfPages, { props: { url: "/a.pdf", name: "a.pdf" } });
		await flushPromises();
		const stray = document.createElement("div");
		stray.dataset.page = "1";
		const unknown = document.createElement("div");
		unknown.dataset.page = "9";
		onVisible?.([
			{ isIntersecting: true, target: stray },
			{ isIntersecting: true, target: unknown },
		]);
		await flushPromises();
		expect(wrapper.findAll("[data-page]")[0]?.find("[data-stub=Skeleton]").exists()).toBe(true);
	});

	it("says when the PDF could not be loaded", async () => {
		pdf.failLoad = true;
		const wrapper = mount(PdfPages, { props: { url: "/bad.pdf", name: "bad.pdf" } });
		await flushPromises();
		expect(wrapper.text()).toContain("This PDF could not be shown.");
	});

	it("watches nothing when it closed while the PDF loaded", async () => {
		let finish: () => void = () => undefined;
		pdf.load = new Promise<void>((resolve) => (finish = resolve));
		const wrapper = mount(PdfPages, { props: { url: "/slow.pdf", name: "slow.pdf" } });
		wrapper.unmount();
		finish();
		await flushPromises();
		expect(onVisible).toBeUndefined();

		pdf.failLoad = true;
		pdf.load = new Promise<void>((resolve) => (finish = resolve));
		const failing = mount(PdfPages, { props: { url: "/slow.pdf", name: "slow.pdf" } });
		failing.unmount();
		finish();
		await flushPromises();
	});

	it("evicts off-window canvases LRU past 12 drawn pages and re-observes them", async () => {
		pdf.numPages = 14;
		const wrapper = mount(PdfPages, { props: { url: "/long.pdf", name: "long.pdf" } });
		await flushPromises();
		const pageEls = wrapper.findAll("[data-page]");
		for (let i = 0; i < 14; i++) {
			onVisible?.([{ isIntersecting: true, target: pageEls[i]!.element }]);
			await flushPromises();
		}
		// Pages 1 and 2 were evicted LRU (back to skeleton and canvas cleared) while pages 3..14 stay drawn.
		expect(pageEls[0]!.find("[data-stub=Skeleton]").exists()).toBe(true);
		expect(pageEls[1]!.find("[data-stub=Skeleton]").exists()).toBe(true);
		expect(pageEls[2]!.find("[data-stub=Skeleton]").exists()).toBe(false);
		expect(pageEls[13]!.find("[data-stub=Skeleton]").exists()).toBe(false);
		expect((pageEls[0]!.get("canvas").element as HTMLCanvasElement).width).toBe(0);
		wrapper.unmount();
	});

	it("caps concurrent renders to 2 and cancels active tasks on unmount", async () => {
		pdf.numPages = 4;
		let active = 0;
		let maxActive = 0;
		const cancelled = vi.fn();
		const resolvers: (() => void)[] = [];
		pdf.renderHook = () => {
			active++;
			maxActive = Math.max(maxActive, active);
			return {
				promise: new Promise<void>((resolve) => {
					resolvers.push(() => {
						active--;
						resolve();
					});
				}),
				cancel: cancelled,
			};
		};
		const wrapper = mount(PdfPages, { props: { url: "/many.pdf", name: "many.pdf" } });
		await flushPromises();
		const pageEls = wrapper.findAll("[data-page]");
		onVisible?.(pageEls.map((p) => ({ isIntersecting: true, target: p.element })));
		await flushPromises();
		expect(maxActive).toBe(2);
		expect(resolvers).toHaveLength(2);

		wrapper.unmount();
		expect(cancelled).toHaveBeenCalledTimes(2);
	});
});

describe("DocumentPages", () => {
	type Watch = (entries: { isIntersecting: boolean; target: Element }[]) => void;
	let onVisible: Watch | undefined;
	const observe = vi.fn<(element: Element) => void>();

	const doc = (pages = 2) => ({
		workspaceId: "w1",
		documentId: "d1",
		name: "Agreement.docx",
		mediaType: DOCUMENT_TYPES.docx,
		pages,
		downloadUrl: "/api/workspaces/w1/documents/d1/file",
	});

	beforeEach(() => {
		observe.mockReset();
		onVisible = undefined;
		vi.stubGlobal(
			"IntersectionObserver",
			class {
				constructor(callback: Watch) {
					onVisible = callback;
				}
				observe(element: Element) {
					observe(element);
				}
				unobserve() {}
				disconnect() {}
			},
		);
	});

	it("lazily requests page images as they enter view, shows page labels, and clears the skeleton on load", async () => {
		const wrapper = mount(DocumentPages, { props: { document: doc(2) } });
		const [first, second] = wrapper.findAll("[data-page]");
		expect(observe).toHaveBeenCalledTimes(2);
		expect(first?.find("img").exists()).toBe(false);
		expect(first?.find("[data-stub=Skeleton]").exists()).toBe(true);
		expect(first?.get("[data-slot=document-page-label]").text()).toBe("Page 1 of 2");
		expect(second?.get("[data-slot=document-page-label]").text()).toBe("Page 2 of 2");

		onVisible?.([
			{ isIntersecting: false, target: second!.element },
			{ isIntersecting: true, target: first!.element },
		]);
		await flushPromises();
		const img = first!.get("img");
		expect(img.attributes("src")).toBe("/api/workspaces/w1/documents/d1/pages/1/image");
		expect(img.attributes("alt")).toBe("Page 1 of Agreement.docx");
		expect(second?.find("img").exists()).toBe(false);

		Object.defineProperty(img.element, "naturalWidth", { configurable: true, value: 1200 });
		Object.defineProperty(img.element, "naturalHeight", { configurable: true, value: 800 });
		await img.trigger("load");
		expect(first!.find("[data-stub=Skeleton]").exists()).toBe(false);
		wrapper.unmount();
	});

	it("caps concurrent page loads to 3 and pumps the next page once one settles", async () => {
		const wrapper = mount(DocumentPages, { props: { document: doc(5) } });
		const pageEls = wrapper.findAll("[data-page]");
		onVisible?.(pageEls.map((page) => ({ isIntersecting: true, target: page.element })));
		await flushPromises();
		expect(wrapper.findAll("img")).toHaveLength(3);

		await pageEls[0]!.get("img").trigger("load");
		expect(wrapper.findAll("img")).toHaveLength(4);
		await pageEls[1]!.get("img").trigger("load");
		expect(wrapper.findAll("img")).toHaveLength(5);
		wrapper.unmount();
	});

	it("shows a recoverable error with Try again and Download when a page fails to load", async () => {
		const wrapper = mount(DocumentPages, { props: { document: doc(1) } });
		const page = wrapper.get("[data-page]");
		onVisible?.([{ isIntersecting: true, target: page.element }]);
		await flushPromises();

		await page.get("img").trigger("error");
		expect(page.get("[data-slot=document-page-error]").text()).toContain("Page 1 could not load.");
		expect(page.get("a").attributes("download")).toBe("Agreement.docx");

		await page.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(page.find("[data-slot=document-page-error]").exists()).toBe(false);
		expect(page.find("img").exists()).toBe(true);
		wrapper.unmount();
	});

	it("shows a download fallback when there are no pages", () => {
		const wrapper = mount(DocumentPages, { props: { document: doc(0) } });
		expect(wrapper.text()).toContain("This document could not load.");
		expect(wrapper.get("a").attributes("download")).toBe("Agreement.docx");
		wrapper.unmount();
	});
});
