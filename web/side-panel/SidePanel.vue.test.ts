// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import type { WorkspaceDocument } from "../workspaces/documents";
import { panelStandIn } from "./look";
import {
	closePanel,
	panelItem,
	viewArtifact,
	viewCitedPage,
	viewDocumentDetails,
	viewDocumentPages,
	viewFile,
	viewWorkspaceChats,
	viewWorkspaceSources,
	type Artifact,
} from "./panel";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const named = (name: string) =>
		vue.defineComponent({
			name,
			inheritAttrs: false,
			setup:
				(_, { slots, attrs }) =>
				() =>
					vue.h("div", { "data-stub": name, "data-props": JSON.stringify(attrs) }, slots.default?.()),
		});
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, disabled: Boolean, tooltip: { type: String, default: "" } },
		emits: ["click"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button", "data-tooltip": props.tooltip, disabled: props.disabled, onClick: () => emit("click") }, props.label),
	});
	const TabButtons = vue.defineComponent({
		name: "TabButtons",
		props: { modelValue: { type: String, default: "" } },
		emits: ["update:modelValue"],
		setup:
			(_, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "TabButtons", onClick: () => emit("update:modelValue", "code") }),
	});
	const TableView = vue.defineComponent({
		name: "TableView",
		emits: ["rows"],
		setup:
			(_, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "TableView", onClick: () => emit("rows", 42) }),
	});
	const PresentMode = vue.defineComponent({
		name: "PresentMode",
		emits: ["close"],
		setup:
			(_, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "PresentMode", onClick: () => emit("close") }),
	});
	return { named, Button, TabButtons, TableView, PresentMode };
});

vi.mock("frappe-ui", () => ({ Button: stubs.Button, TabButtons: stubs.TabButtons, Skeleton: stubs.named("Skeleton") }));
vi.mock("../artifacts/DocumentView.vue", () => ({ __esModule: true, default: stubs.named("DocumentView") }));
vi.mock("../artifacts/HtmlView.vue", () => ({ __esModule: true, default: stubs.named("HtmlView") }));
vi.mock("../artifacts/PresentMode.vue", () => ({ __esModule: true, default: stubs.PresentMode }));
vi.mock("../artifacts/SlidesView.vue", () => ({ __esModule: true, default: stubs.named("SlidesView") }));
vi.mock("./PdfPages.vue", () => ({ __esModule: true, default: stubs.named("PdfPages") }));
vi.mock("./DocumentPages.vue", () => ({ __esModule: true, default: stubs.named("DocumentPages") }));
vi.mock("./TableView.vue", () => ({ __esModule: true, default: stubs.TableView }));
vi.mock("./TextView.vue", () => ({ __esModule: true, default: stubs.named("TextView") }));
vi.mock("../workspaces/DocumentDetails.vue", () => ({ __esModule: true, default: stubs.named("DocumentDetails") }));
vi.mock("../workspaces/SourcesPanel.vue", () => ({ __esModule: true, default: stubs.named("SourcesPanel") }));
vi.mock("../workspaces/WorkspaceChatsPanel.vue", () => ({ __esModule: true, default: stubs.named("WorkspaceChatsPanel") }));
// Loaded with import(): the loader takes `default` from an ES module only.
vi.mock("../workspaces/SourcePage.vue", () => ({ __esModule: true, default: stubs.named("SourcePage") }));

import PanelPlaceholder from "./PanelPlaceholder.vue";
import SidePanel from "./SidePanel.vue";

const DECK = "<section><h1>One</h1></section>";

const doc: WorkspaceDocument = {
	id: "d1",
	name: "report.pdf",
	mediaType: "application/pdf",
	size: 10,
	status: "ready",
	error: null,
	createdAt: "2026-12-01T00:00:00Z",
	pages: 3,
	progress: null,
};

function artifact(overrides: Partial<Artifact>) {
	return ref<Artifact>({ id: "a", kind: "slides", title: "Deck", content: DECK, writing: false, ...overrides });
}

function details() {
	viewDocumentDetails({ workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined }, null);
}

function sources() {
	viewWorkspaceSources({
		workspaceId: "w1",
		workspaceName: "Audit",
		editable: true,
		documents: () => [doc],
		onChanged: () => undefined,
		onUpload: async () => undefined,
	});
}

function chats() {
	viewWorkspaceChats({
		workspaceId: "w1",
		workspaceName: "Audit",
		shared: true,
		chats: () => [],
		onOpen: () => undefined,
	});
}

let narrow = false;

beforeEach(() => {
	narrow = false;
	vi.stubGlobal("matchMedia", () => ({
		get matches() {
			return narrow;
		},
	}));
});

afterEach(() => {
	closePanel();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("SidePanel", () => {
	it("shows each kind of item with its viewer", async () => {
		const wrapper = mount(SidePanel, { attachTo: document.body });
		expect(wrapper.find("aside").exists()).toBe(false);

		viewFile({ url: "/a.pdf", name: "a.pdf", mediaType: "application/pdf" });
		await flushPromises();
		expect(wrapper.find("[data-stub=PdfPages]").exists()).toBe(true);
		expect(wrapper.find("a[aria-label='Open in a new tab']").exists()).toBe(true);

		viewFile({ url: "/a.csv", name: "a.csv", mediaType: "text/csv" });
		await flushPromises();
		await wrapper.get("[data-stub=TableView]").trigger("click");
		expect(wrapper.text()).toContain("42 rows");

		viewFile({ url: "/a.txt", name: "a.txt", mediaType: "text/plain" });
		await flushPromises();
		expect(wrapper.find("[data-stub=TextView]").exists()).toBe(true);

		viewFile({ url: "/a.png", name: "a.png", mediaType: "image/png" });
		await flushPromises();
		expect(wrapper.get("img").attributes("alt")).toBe("a.png");

		viewCitedPage({ workspaceId: "w", sourceId: "s", sourceName: "Report", page: 2, quotes: ["q"] });
		await flushPromises();
		expect(wrapper.find("[data-stub=SourcePage]").exists()).toBe(true);

		viewArtifact("doc", artifact({ kind: "document", content: "# Hi" }));
		await flushPromises();
		expect(wrapper.find("[data-stub=DocumentView]").exists()).toBe(true);

		viewArtifact("page", artifact({ kind: "html", content: "<p>Hi</p>" }));
		await flushPromises();
		await wrapper.get("[data-stub=TabButtons]").trigger("click");
		expect(wrapper.get("[data-stub=HtmlView]").attributes("data-props")).toContain('"view":"code"');

		details();
		await flushPromises();
		expect(wrapper.find("[data-stub=DocumentDetails]").exists()).toBe(true);
		const log = wrapper.get("[data-slot=document-log-toggle]");
		await log.trigger("click");
		expect(wrapper.get("[data-stub=DocumentDetails]").attributes("data-props")).toContain('"log-open":true');

		sources();
		await flushPromises();
		expect(wrapper.find("[data-stub=SourcesPanel]").exists()).toBe(true);
		expect(wrapper.find("[data-slot=sources-panel-upload]").exists()).toBe(true);
		viewFile({ url: "/from-sources.pdf", name: "spec.pdf", mediaType: "application/pdf" });
		await flushPromises();
		await wrapper.get("[data-slot=panel-back]").trigger("click");
		await flushPromises();
		expect(wrapper.find("[data-stub=SourcesPanel]").exists()).toBe(true);

		viewDocumentPages({
			workspaceId: "w1",
			documentId: "d-docx",
			name: "Agreement.docx",
			mediaType: DOCUMENT_TYPES.docx,
			pages: 4,
			downloadUrl: "/api/workspaces/w1/documents/d-docx/file",
		});
		await flushPromises();
		expect(wrapper.find("[data-stub=DocumentPages]").exists()).toBe(true);
		expect(wrapper.text()).toContain("4 pages");
		expect(wrapper.find("a[download='Agreement.docx']").exists()).toBe(true);
		expect(wrapper.find("a[aria-label='Open in a new tab']").exists()).toBe(false);
		await wrapper.get("[data-slot=panel-back]").trigger("click");
		await flushPromises();
		expect(wrapper.find("[data-stub=SourcesPanel]").exists()).toBe(true);

		chats();
		await flushPromises();
		expect(wrapper.find("[data-stub=WorkspaceChatsPanel]").exists()).toBe(true);

		await wrapper.findAll("[data-stub=Button]").at(-1)?.trigger("click");
		expect(panelItem.value).toBeNull();
		wrapper.unmount();
	});

	it("presents a deck, and copies an artifact", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn<(text: string) => Promise<void>>().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
		vi.stubGlobal("navigator", { clipboard: { writeText } });
		viewArtifact("deck", artifact({}));
		const wrapper = mount(SidePanel, { attachTo: document.body });
		await flushPromises();
		expect(wrapper.find("[data-stub=SlidesView]").exists()).toBe(true);

		const present = wrapper.findAll("[data-stub=Button]").find((button) => button.text() === "Present");
		await present?.trigger("click");
		await flushPromises();
		expect(wrapper.find("[data-stub=PresentMode]").exists()).toBe(true);
		// Escape is Present mode's while it shows.
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		expect(panelItem.value).not.toBeNull();
		await wrapper.get("[data-stub=PresentMode]").trigger("click");
		expect(wrapper.find("[data-stub=PresentMode]").exists()).toBe(false);

		const copy = () => wrapper.findAll("[data-stub=Button]").find((button) => button.attributes("data-tooltip") !== "Close (Esc)" && button.text() === "");
		await copy()?.trigger("click");
		await flushPromises();
		expect(writeText).toHaveBeenCalledWith(DECK);
		expect(copy()?.attributes("data-tooltip")).toBe("Copied");
		await copy()?.trigger("click");
		await flushPromises();
		vi.advanceTimersByTime(2000);
		await nextTick();
		expect(copy()?.attributes("data-tooltip")).toBe("Copy HTML");
		wrapper.unmount();
	});

	it("closes on Escape, unless a field, menu or dialog uses it", async () => {
		viewFile({ url: "/a.txt", name: "a.txt", mediaType: "text/plain" });
		const wrapper = mount(SidePanel, { attachTo: document.body });
		await flushPromises();
		const input = document.createElement("input");
		document.body.append(input);
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		handled.preventDefault();
		document.body.dispatchEvent(handled);
		expect(panelItem.value).not.toBeNull();
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		expect(panelItem.value).toBeNull();
		wrapper.unmount();
	});

	it("takes focus when it covers the page", async () => {
		narrow = true;
		const wrapper = mount(SidePanel, { attachTo: document.body });
		viewFile({ url: "/a.png", name: "a.png", mediaType: "image/png" });
		await flushPromises();
		expect(document.activeElement?.getAttribute("data-slot")).toBe("side-panel");
		wrapper.unmount();
	});
});

describe("PanelPlaceholder", () => {
	it("draws the stand-in for each kind of item", async () => {
		panelStandIn.shown = false;
		const wrapper = mount(PanelPlaceholder, { attachTo: document.body });
		expect(panelStandIn.shown).toBe(true);
		expect(wrapper.find("aside").exists()).toBe(false);

		const cases: [() => void, string][] = [
			[() => viewArtifact("a", artifact({ title: "" })), "Untitled"],
			[() => viewArtifact("b", artifact({ kind: "document", title: "Notes" })), "Notes"],
			[details, "Details"],
			[sources, "Sources"],
			[chats, "Your chats"],
			[() => viewCitedPage({ workspaceId: "w", sourceId: "s", sourceName: "Report", page: 4, quotes: [] }), "Page 4"],
			[
				() =>
					viewDocumentPages({
						workspaceId: "w",
						documentId: "d",
						name: "Rates.xlsx",
						mediaType: DOCUMENT_TYPES.xlsx,
						pages: 3,
						downloadUrl: "/api/workspaces/w/documents/d/file",
					}),
				"3 pages",
			],
			[() => viewFile({ url: "/t.csv", name: "t.csv", mediaType: "text/csv" }), "t.csv"],
			[() => viewFile({ url: "/i.png", name: "i.png", mediaType: "image/png" }), "i.png"],
		];
		for (const [show, text] of cases) {
			show();
			await nextTick();
			expect(wrapper.text()).toContain(text);
		}
		details();
		await nextTick();
		viewDocumentDetails({ workspaceId: "w1", document: { ...doc, name: "notes", mediaType: "application/x-unknown" }, current: () => doc, onChanged: () => undefined }, null);
		await nextTick();
		await wrapper.findAll("[data-stub=Button]").at(-1)?.trigger("click");
		expect(panelItem.value).toBeNull();
		wrapper.unmount();
	});
});
