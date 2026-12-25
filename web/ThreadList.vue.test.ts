// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ThreadSummary } from "./threads";

type MenuOption = { label: string; onClick?: () => void };

const { uiStubs, threadState, searchState, dialogMock, downloadThreadMarkdown, toastMock } = await vi.hoisted(async () => {
	const vue = await import("vue");

	const TextInput = vue.defineComponent({
		name: "TextInput",
		props: { modelValue: { type: String, default: "" }, type: String, placeholder: String },
		emits: ["update:modelValue", "keydown"],
		setup: (props, { slots, emit, attrs }) => () =>
			vue.h("div", [
				slots.prefix?.(),
				vue.h("input", {
					...attrs,
					type: props.type ?? "text",
					value: props.modelValue,
					placeholder: props.placeholder,
					onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
					onKeydown: (event: KeyboardEvent) => emit("keydown", event),
				}),
			]),
	});

	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => MenuOption[], default: () => [] }, align: String },
		setup: (props, { slots }) => () =>
			vue.h("div", { "data-stub": "dropdown" }, [
				slots.trigger?.(),
				...props.options.map((opt) =>
					vue.h(
						"button",
						{
							type: "button",
							"data-menu-option": opt.label,
							onClick: () => opt.onClick?.(),
						},
						opt.label,
					),
				),
			]),
	});

	const ScrollArea = vue.defineComponent({
		name: "ScrollArea",
		props: { viewportClass: String },
		setup: (_, { slots, attrs }) => () => vue.h("div", { ...attrs, "data-stub": "scroll-area" }, slots.default?.()),
	});

	const SidebarItem = vue.defineComponent({
		name: "SidebarItem",
		props: { label: String, active: Boolean },
		emits: ["click", "pointerenter", "focusin", "touchstart"],
		setup: (props, { slots, emit, attrs }) => () =>
			vue.h(
				"div",
				{
					...attrs,
					"data-slot": "sidebar-item",
					"data-state": props.active ? "active" : "inactive",
					"data-label": props.label,
					onClick: (event: MouseEvent) => emit("click", event),
					onPointerenter: (event: PointerEvent) => emit("pointerenter", event),
					onFocusin: (event: FocusEvent) => emit("focusin", event),
					onTouchstart: (event: TouchEvent) => emit("touchstart", event),
				},
				[slots.default?.(), slots.suffix?.()],
			),
	});

	const SidebarLabel = vue.defineComponent({
		name: "SidebarLabel",
		setup: (_, { slots }) => () => vue.h("h3", { "data-stub": "sidebar-label" }, slots.default?.()),
	});

	const Skeleton = vue.defineComponent({
		name: "Skeleton",
		setup: (_, { attrs }) => () => vue.h("div", { ...attrs, "data-stub": "skeleton" }),
	});

	return {
		uiStubs: { Dropdown, ScrollArea, SidebarItem, SidebarLabel, Skeleton, TextInput },
		threadState: {
			threads: vue.ref<ThreadSummary[]>([]),
			listLoaded: vue.ref(true),
			current: vue.ref(""),
			prefetch: vi.fn<(id: string) => void>(),
			rename: vi.fn<(id: string, title: string) => Promise<void>>(() => Promise.resolve()),
			trash: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
			restore: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
		},
		searchState: {
			hits: vue.ref<{ id: string; title: string; excerpt: string }[]>([]),
			searching: vue.ref(false),
			failed: vue.ref(false),
		},
		dialogMock: {
			prompt: vi.fn<(args: { onConfirm?: (payload: { values: Record<string, unknown> }) => unknown }) => void>(),
			danger: vi.fn<(args: { onConfirm?: () => unknown }) => void>(),
		},
		downloadThreadMarkdown: vi.fn<(id: string, title: string) => Promise<void>>(() => Promise.resolve()),
		toastMock: { success: vi.fn<(message: string, options?: { action?: { onClick: () => void } }) => void>(), error: vi.fn<(message: string) => void>() },
	};
});

vi.mock("frappe-ui", () => uiStubs);
vi.mock("./threads", () => ({ useThreads: () => threadState }));
vi.mock("./thread-search", async () => {
	const actual = await vi.importActual<typeof import("./thread-search")>("./thread-search");
	return {
		excerptPieces: actual.excerptPieces,
		useThreadSearch: () => searchState,
	};
});
vi.mock("./dialogs", () => ({ dialog: dialogMock }));
vi.mock("./export-markdown", () => ({ downloadThreadMarkdown }));
vi.mock("./toasts", () => ({ toast: toastMock }));

import ThreadList from "./ThreadList.vue";

function makeThread(overrides: Partial<ThreadSummary> & { id: string; title: string; updatedAt: string }): ThreadSummary {
	return {
		messages: 1,
		...overrides,
	};
}

describe("ThreadList", () => {
	beforeEach(() => {
		threadState.threads.value = [];
		threadState.listLoaded.value = true;
		threadState.current.value = "";
		threadState.prefetch.mockReset();
		threadState.rename.mockReset().mockResolvedValue(undefined);
		threadState.trash.mockReset().mockResolvedValue(undefined);
		threadState.restore.mockReset().mockResolvedValue(undefined);
		toastMock.success.mockReset();
		searchState.hits.value = [];
		searchState.searching.value = false;
		searchState.failed.value = false;
		dialogMock.prompt.mockReset();
		dialogMock.danger.mockReset();
		downloadThreadMarkdown.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("groups threads across Today, Yesterday, Previous 7 days, and Older, renders schedule metadata, and handles actions", async () => {
		const now = Date.now();
		const day = 24 * 60 * 60 * 1000;
		threadState.threads.value = [
			makeThread({ id: "t-today", title: "Daily brief · 6 Dec", updatedAt: new Date(now).toISOString(), scheduleId: "s1", unread: true }),
			makeThread({ id: "t-yday", title: "Yesterday chat", updatedAt: new Date(now - day).toISOString(), scheduleId: "s2" }),
			makeThread({ id: "t-week", title: "Last week chat", updatedAt: new Date(now - 3 * day).toISOString() }),
			makeThread({ id: "t-old", title: "Old chat", updatedAt: new Date(now - 20 * day).toISOString() }),
		];
		threadState.current.value = "t-today";

		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;

		const wrapper = mount(ThreadList, {
			props: { scroll: true, highlight: true },
			slots: { default: "<div data-slot='workspace-slot'>Workspaces</div>" },
		});
		await flushPromises();
		await nextTick();

		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		const labels = wrapper.findAll("[data-stub='sidebar-label']").map((el) => el.text());
		expect(labels).toEqual(["Today", "Yesterday", "Previous 7 days", "Older"]);
		expect(wrapper.find("[data-slot='workspace-slot']").exists()).toBe(true);
		expect(wrapper.find("[aria-label='Scheduled']").exists()).toBe(true);
		expect(wrapper.find("[aria-label='Unread']").exists()).toBe(true);

		// Selecting and prefetching rows.
		const items = wrapper.findAll("[data-slot='sidebar-item']");
		await items[0]?.trigger("click");
		await items[0]?.trigger("pointerenter");
		await items[0]?.trigger("focusin");
		await items[0]?.trigger("touchstart");
		expect(wrapper.emitted("select")).toEqual([["t-today"]]);
		expect(threadState.prefetch).toHaveBeenCalledWith("t-today");

		// Menu actions: Rename, Export as Markdown, Move to trash.
		await items[0]?.get("[data-menu-option='Rename']").trigger("click");
		expect(dialogMock.prompt).toHaveBeenCalledTimes(1);
		const promptArgs = dialogMock.prompt.mock.calls[0]?.[0];
		await promptArgs?.onConfirm?.({ values: { title: "Renamed" } });
		expect(threadState.rename).toHaveBeenCalledWith("t-today", "Renamed");

		await items[0]?.get("[data-menu-option='Export as Markdown']").trigger("click");
		await flushPromises();
		expect(downloadThreadMarkdown).toHaveBeenCalledWith("t-today", "Daily brief · 6 Dec");

		await items[0]?.get("[data-menu-option='Move to trash']").trigger("click");
		await flushPromises();
		expect(dialogMock.danger).not.toHaveBeenCalled();
		expect(threadState.trash).toHaveBeenCalledWith("t-today");
		toastMock.success.mock.calls[0]?.[1]?.action?.onClick();
		expect(threadState.restore).toHaveBeenCalledWith("t-today");

		wrapper.unmount();
	});

	it("renders skeleton while list is loading and handles search states (loading, hits with highlights, empty, failed, Esc clear)", async () => {
		threadState.listLoaded.value = false;
		const wrapper = mount(ThreadList, { props: { highlight: true } });
		expect(wrapper.find("[data-stub='skeleton']").exists()).toBe(true);

		// Start searching -> shows loading skeletons when no hits yet.
		searchState.searching.value = true;
		const input = wrapper.get("input[type='search']");
		await input.setValue("budget");
		await nextTick();
		expect(wrapper.find("[aria-label='Searching chats']").exists()).toBe(true);

		// Search hits with highlighted <mark> excerpts.
		searchState.searching.value = false;
		threadState.current.value = "h1";
		searchState.hits.value = [
			{ id: "h1", title: "Q4 Budget", excerpt: "Planned \uE000budget\uE001 for Q4" },
			{ id: "h2", title: "No excerpt", excerpt: "" },
		];
		await nextTick();
		const hitButtons = wrapper.findAll("[data-slot='thread-search-results'] button");
		expect(hitButtons).toHaveLength(2);
		expect(hitButtons[0]?.get("mark").text()).toBe("budget");
		expect(hitButtons[0]?.text()).toContain("Planned budget for Q4");

		await hitButtons[0]?.trigger("pointerenter");
		expect(threadState.prefetch).toHaveBeenCalledWith("h1");
		await hitButtons[0]?.trigger("click");
		expect(wrapper.emitted("select")).toEqual([["h1"]]);

		// Empty hits state.
		searchState.hits.value = [];
		await nextTick();
		expect(wrapper.text()).toContain("No chats match.");

		// Failed search state.
		searchState.failed.value = true;
		await nextTick();
		expect(wrapper.text()).toContain("Search did not work. Try again.");

		// Pressing Escape clears the search query.
		await input.trigger("keydown", { key: "Escape" });
		await nextTick();
		expect((input.element as HTMLInputElement).value).toBe("");
		expect(wrapper.find("[data-slot='thread-search-results']").exists()).toBe(false);

		wrapper.unmount();
	});

	it("toggles inline search in place when paired with an action slot", async () => {
		const wrapper = mount(ThreadList, {
			props: { highlight: true },
			slots: { action: "<button type='button'>New chat</button>" },
		});

		expect(wrapper.find("input[type='search']").exists()).toBe(false);
		await wrapper.get("button[aria-label='Search chats']").trigger("click");
		const input = wrapper.get("input[type='search']");

		await input.setValue("budget");
		await wrapper.get("button[aria-label='Clear search']").trigger("click");
		expect((input.element as HTMLInputElement).value).toBe("");
		expect(wrapper.find("input[type='search']").exists()).toBe(true);

		await wrapper.get("button[aria-label='Close search']").trigger("click");
		expect(wrapper.find("input[type='search']").exists()).toBe(false);

		wrapper.unmount();
	});
});
