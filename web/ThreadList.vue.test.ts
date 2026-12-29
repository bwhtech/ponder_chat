// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ThreadSummary } from "./threads";

type MenuOption = { label: string; onClick?: () => void };
type MenuGroup = { group: string; options: MenuOption[] };

const { uiStubs, threadState, searchState, dialogMock, downloadThreadMarkdown, toastMock } = await vi.hoisted(async () => {
	const vue = await import("vue");

	const TextInput = vue.defineComponent({
		name: "TextInput",
		props: { modelValue: { type: String, default: "" }, type: String, placeholder: String },
		emits: ["update:modelValue", "keydown"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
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
		props: { options: { type: Array as () => (MenuOption | MenuGroup)[], default: () => [] }, align: String },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "dropdown" }, [
					slots.trigger?.(),
					...props.options
						.flatMap((item) => ("group" in item ? item.options : [item]))
						.map((opt) =>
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

	const Tooltip = vue.defineComponent({
		name: "Tooltip",
		props: { text: String },
		setup:
			(_, { slots }) =>
			() =>
				slots.default?.(),
	});

	const ScrollArea = vue.defineComponent({
		name: "ScrollArea",
		props: { viewportClass: String },
		setup:
			(_, { slots, attrs }) =>
			() =>
				vue.h("div", { ...attrs, "data-stub": "scroll-area" }, slots.default?.()),
	});

	const SidebarItem = vue.defineComponent({
		name: "SidebarItem",
		props: { label: String, active: Boolean },
		emits: ["click", "pointerenter", "focusin", "touchstart"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h(
					"div",
					{
						...attrs,
						"data-slot": "sidebar-item",
						"data-state": props.active ? "active" : "inactive",
						"data-label": props.label,
						onPointerenter: (event: PointerEvent) => emit("pointerenter", event),
						onFocusin: (event: FocusEvent) => emit("focusin", event),
						onTouchstart: (event: TouchEvent) => emit("touchstart", event),
					},
					[
						vue.h("button", { type: "button", onClick: (event: MouseEvent) => emit("click", event) }, slots.default?.()),
						vue.h("div", { "data-slot": "sidebar-item-suffix" }, slots.suffix?.()),
					],
				),
	});

	const SidebarLabel = vue.defineComponent({
		name: "SidebarLabel",
		setup:
			(_, { slots }) =>
			() =>
				vue.h("h3", { "data-stub": "sidebar-label" }, slots.default?.()),
	});

	const Skeleton = vue.defineComponent({
		name: "Skeleton",
		setup:
			(_, { attrs }) =>
			() =>
				vue.h("div", { ...attrs, "data-stub": "skeleton" }),
	});

	return {
		uiStubs: { Dropdown, ScrollArea, SidebarItem, SidebarLabel, Skeleton, TextInput, Tooltip },
		threadState: {
			threads: vue.ref<ThreadSummary[]>([]),
			listLoaded: vue.ref(true),
			listFailed: vue.ref(false),
			listRetrying: vue.ref(false),
			current: vue.ref(""),
			prefetch: vi.fn<(id: string) => void>(),
			refresh: vi.fn<() => Promise<void>>(() => Promise.resolve()),
			rename: vi.fn<(id: string, title: string) => Promise<void>>(() => Promise.resolve()),
			trash: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
			restore: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
		},
		searchState: {
			hits: vue.ref<{ id: string; title: string; excerpt: string }[]>([]),
			searching: vue.ref(false),
			retrying: vue.ref(false),
			showSkeleton: vue.ref(false),
			showSpinner: vue.ref(false),
			stale: vue.ref(false),
			failed: vue.ref(false),
			flush: vi.fn<() => Promise<{ id: string; title: string; excerpt: string }[]>>(() => Promise.resolve([])),
			retry: vi.fn<() => Promise<boolean>>(() => Promise.resolve(false)),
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
		threadState.listFailed.value = false;
		threadState.listRetrying.value = false;
		threadState.current.value = "";
		threadState.prefetch.mockReset();
		threadState.refresh.mockReset().mockResolvedValue(undefined);
		threadState.rename.mockReset().mockResolvedValue(undefined);
		threadState.trash.mockReset().mockResolvedValue(undefined);
		threadState.restore.mockReset().mockResolvedValue(undefined);
		toastMock.success.mockReset();
		searchState.hits.value = [];
		searchState.searching.value = false;
		searchState.retrying.value = false;
		searchState.showSkeleton.value = false;
		searchState.showSpinner.value = false;
		searchState.stale.value = false;
		searchState.failed.value = false;
		searchState.flush.mockReset().mockResolvedValue([]);
		searchState.retry.mockReset().mockResolvedValue(false);
		dialogMock.prompt.mockReset();
		dialogMock.danger.mockReset();
		downloadThreadMarkdown.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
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

		const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);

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
		await items[0]?.get("button").trigger("click");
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
		searchState.showSkeleton.value = true;
		const input = wrapper.get("input[type='search']");
		await input.setValue("budget");
		await nextTick();
		expect(wrapper.find("[aria-label='Searching chats']").exists()).toBe(true);

		// Search hits with highlighted <mark> excerpts.
		searchState.searching.value = false;
		searchState.showSkeleton.value = false;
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
		expect(wrapper.text()).toContain("No chats match");

		// Failed search state with Try again action.
		searchState.failed.value = true;
		await nextTick();
		expect(wrapper.text()).toContain("Couldn’t search chats");
		await wrapper.get("[data-slot='thread-search-results'] button").trigger("click");
		expect(searchState.retry).toHaveBeenCalled();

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

	it("supports combobox arrow-key selection, pointer clearing, Enter flush, and IME-safe Escape", async () => {
		const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);

		const parentKeydown = vi.fn();
		const host = document.createElement("div");
		host.addEventListener("keydown", parentKeydown);
		document.body.append(host);

		const wrapper = mount(ThreadList, {
			attachTo: host,
			props: { highlight: true },
			slots: { action: "<button type='button'>New chat</button>" },
		});
		await wrapper.get("button[aria-label='Search chats']").trigger("click");
		const input = wrapper.get("input[type='search']");
		expect(input.attributes("role")).toBe("combobox");
		expect(input.attributes("aria-controls")).toBeUndefined();

		await input.setValue("budget");
		searchState.hits.value = [
			{ id: "h1", title: "Q4 Budget", excerpt: "Planned \uE000budget\uE001" },
			{ id: "h2", title: "Annual Budget", excerpt: "Yearly \uE000budget\uE001" },
		];
		await nextTick();

		expect(input.attributes("aria-controls")).toBe("thread-search-listbox");
		const options = wrapper.findAll("[role='option']");
		expect(options).toHaveLength(2);
		expect(options[0]?.attributes("tabindex")).toBe("-1");

		// Arrow keys move keyboard selection and scroll the highlighted option into view.
		await input.trigger("keydown", { key: "ArrowDown" });
		await nextTick();
		expect(input.attributes("aria-activedescendant")).toBe("search-hit-h1");
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		await input.trigger("keydown", { key: "ArrowDown" });
		await nextTick();
		expect(input.attributes("aria-activedescendant")).toBe("search-hit-h2");
		await input.trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("select")).toEqual([["h2"]]);

		// Moving the pointer over the same option clears keyboard mode so Enter opens the first hit again.
		await options[1]?.trigger("pointermove");
		await nextTick();
		expect(input.attributes("aria-activedescendant")).toBeUndefined();
		await input.trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("select")).toEqual([["h2"], ["h1"]]);

		// Pressing Enter while results are stale flushes the query and opens the first fresh match.
		searchState.stale.value = true;
		searchState.flush.mockResolvedValueOnce([{ id: "fresh-1", title: "Fresh match", excerpt: "" }]);
		await input.trigger("keydown", { key: "Enter" });
		await flushPromises();
		expect(wrapper.emitted("select")).toEqual([["h2"], ["h1"], ["fresh-1"]]);

		// Escape during IME composition keeps search open AND stops propagation so a parent BottomSheet stays open.
		parentKeydown.mockClear();
		await input.trigger("keydown", { key: "Escape", isComposing: true });
		await nextTick();
		expect((input.element as HTMLInputElement).value).toBe("budget");
		expect(parentKeydown).not.toHaveBeenCalled();

		// Pressing Escape from the search error's Try again button closes search without bubbling to the sheet.
		searchState.hits.value = [];
		searchState.failed.value = true;
		await nextTick();
		const retryButton = wrapper.get("[data-slot='sidebar-notice-action']");
		await retryButton.trigger("keydown", { key: "Escape" });
		await nextTick();
		expect(wrapper.find("input[type='search']").exists()).toBe(false);
		expect(parentKeydown).not.toHaveBeenCalled();

		wrapper.unmount();
	});

	it("renders empty, chats load failure, and combined load failure notices and restores retry focus cleanly", async () => {
		const host = document.createElement("div");
		document.body.append(host);

		// Empty list once loaded.
		threadState.listLoaded.value = true;
		threadState.threads.value = [];
		const wrapper = mount(ThreadList, { attachTo: host, props: { highlight: true } });
		expect(wrapper.text()).toContain("No chats yet");

		// Chats load failure: focusing Try again and recovering moves focus to the first real chat button.
		threadState.listLoaded.value = false;
		threadState.listFailed.value = true;
		threadState.refresh.mockImplementationOnce(async () => {
			threadState.threads.value = [makeThread({ id: "t-recovered", title: "Recovered chat", updatedAt: new Date().toISOString() })];
			threadState.listLoaded.value = true;
			threadState.listFailed.value = false;
		});
		await nextTick();
		expect(wrapper.text()).toContain("Couldn’t load chats");
		const chatsRetry = wrapper.get("[data-slot='sidebar-notice-action']");
		(chatsRetry.element as HTMLButtonElement).focus();
		await chatsRetry.trigger("click");
		await flushPromises();
		await nextTick();
		const firstRowButton = wrapper.get("[data-slot='thread-group'] [data-slot='sidebar-item'] > button").element;
		expect(document.activeElement).toBe(firstRowButton);

		// Search retry: if focus moves elsewhere while retrying, settling does not steal focus back.
		const searchInput = wrapper.get("input[type='search']");
		await searchInput.setValue("budget");
		searchState.failed.value = true;
		let finishSearchRetry!: (ok: boolean) => void;
		searchState.retry.mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					finishSearchRetry = resolve;
				}),
		);
		await nextTick();
		const searchRetry = wrapper.get("[data-slot='sidebar-notice-action']");
		(searchRetry.element as HTMLButtonElement).focus();
		await searchRetry.trigger("click");
		const clearButton = wrapper.get("button[aria-label='Clear search']").element as HTMLButtonElement;
		clearButton.focus();
		searchState.failed.value = false;
		finishSearchRetry(true);
		await flushPromises();
		await nextTick();
		expect(document.activeElement).toBe(clearButton);

		// Combined workspaces + chats load failure renders one unified notice and guards pending clicks via aria-disabled.
		await wrapper.get("button[aria-label='Clear search']").trigger("click");
		let retried = 0;
		const onRetry = () => {
			retried += 1;
		};
		await wrapper.setProps({ combinedError: { pending: false, onRetry } });
		expect(wrapper.text()).toContain("Couldn’t load chats and workspaces");
		await wrapper.get("[data-slot='sidebar-notice-action']").trigger("click");
		expect(retried).toBe(1);

		await wrapper.setProps({ combinedError: { pending: true, onRetry } });
		const pendingBtn = wrapper.get("[data-slot='sidebar-notice-action']");
		expect(pendingBtn.attributes("aria-disabled")).toBe("true");
		await pendingBtn.trigger("click");
		expect(retried).toBe(1);

		wrapper.unmount();
	});
});
