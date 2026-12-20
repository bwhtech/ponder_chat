// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrgDocument, OrgWorkspace, WorkspacesReport } from "../api";
import { isMobile } from "../lib/viewport";
import Workspaces from "./Workspaces.vue";

/** Light stand-ins for frappe-ui and the child components: they draw their text and slots, and pass clicks and v-model updates on. */
const kit = vi.hoisted(() => {
	type Vue = typeof import("vue");
	type Slots = import("vue").Slots;
	type VNodeChild = import("vue").VNodeChild;
	type Item = Record<string, unknown>;
	/** The props each stub was last drawn with, by its name, for a test to read or to call its listeners. */
	const seen = new Map<string, Item>();
	const isRecord = (value: unknown): value is Item => typeof value === "object" && value !== null;
	const invoke = (fn: unknown, ...args: unknown[]): unknown => (typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined);
	const list = (value: unknown): Item[] => {
		const items: unknown[] = Array.isArray(value) ? value : [];
		return items.filter(isRecord);
	};
	const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : undefined);
	const TEXT = ["title", "label", "description", "body", "subtitle", "text", "value"];
	const build = (vue: Vue) => {
		const { camelize, defineComponent, h } = vue;
		// Attributes keep the template's spelling, such as primary-action: both spellings are read.
		const both = (attrs: Item): Item => ({ ...attrs, ...Object.fromEntries(Object.entries(attrs).map(([key, value]) => [camelize(key), value])) });
		const all = (slots: Slots, props?: Item) => Object.values(slots).flatMap((slot) => (typeof slot === "function" ? slot(props) : []));
		const texts = (attrs: Item) =>
			TEXT.flatMap((key) => {
				const value = text(attrs[key]);
				return value === undefined ? [] : [h("span", { "data-attr": key }, value)];
			});
		const data = (attrs: Item) => Object.fromEntries(Object.entries(attrs).filter(([key]) => key.startsWith("data-")));
		const component = (name: string, render: (attrs: Item, slots: Slots) => VNodeChild) =>
			defineComponent({
				name,
				inheritAttrs: false,
				setup: (_, { attrs, slots }) => () => {
					const given = both(attrs);
					seen.set(name, given);
					return render(given, slots);
				},
			});
		const generic = (name: string) =>
			component(name, (attrs, slots) =>
				h(
					"div",
					{ ...data(attrs), class: attrs.class, "data-stub": name, "data-route": text(attrs.route), "aria-label": text(attrs["aria-label"]), onClick: (event: Event) => invoke(attrs.onClick, event) },
					[...texts(attrs), ...list(attrs.items).map((item) => h("span", { "data-item": "" }, text(item.label))), ...all(slots)],
				),
			);
		const Button = component("Button", (attrs, slots) =>
			h(
				"button",
				{
					"data-stub": "Button",
					type: attrs.type === "submit" ? "submit" : "button",
					disabled: attrs.disabled === true || attrs.disabled === "",
					"aria-label": text(attrs["aria-label"]),
					"data-route": text(attrs.route),
					onClick: (event: Event) => invoke(attrs.onClick, event),
				},
				[text(attrs.label) ?? "", ...all(slots)],
			),
		);
		const Dropdown = component("Dropdown", (attrs, slots) =>
			h("div", { "data-stub": "Dropdown" }, [
				...all(slots),
				...list(attrs.options).map((option) => h("button", { "data-option": text(option.label), onClick: () => invoke(option.onClick) }, text(option.label))),
			]),
		);
		const TabButtons = component("TabButtons", (attrs, slots) =>
			h(
				"div",
				{ "data-stub": "TabButtons", "data-value": text(attrs.modelValue) },
				list(attrs.options).map((option) =>
					h("button", { "data-tab": text(option.value), onClick: () => invoke(attrs["onUpdate:modelValue"], option.value) }, [
						text(option.label) ?? "",
						...(slots.suffix?.({ button: option }) ?? []),
					]),
				),
			),
		);
		const input = (name: string, tag: "input" | "textarea" = "input") =>
			component(name, (attrs, slots) =>
				h("div", { "data-stub": name }, [
					h(tag, {
						value: text(attrs.modelValue) ?? "",
						"aria-label": text(attrs["aria-label"]) ?? text(attrs.label),
						onInput: (event: Event) => invoke(attrs["onUpdate:modelValue"], (event.target as HTMLInputElement).value),
					}),
					...texts(attrs),
					...all(slots),
				]),
			);
		const Switch = component("Switch", (attrs) =>
			h("button", {
				"data-stub": "Switch",
				role: "switch",
				"aria-checked": String(attrs.modelValue === true),
				"aria-label": text(attrs["aria-label"]) ?? text(attrs.label),
				onClick: () => invoke(attrs["onUpdate:modelValue"], attrs.modelValue !== true),
			}),
		);
		const Alert = component("Alert", (attrs, slots) => {
			const action = isRecord(attrs.primaryAction) ? attrs.primaryAction : null;
			return h("div", { "data-stub": "Alert" }, [
				...texts(attrs),
				...all(slots),
				action ? h("button", { "data-action": "primary", onClick: () => invoke(action.onClick) }, text(action.label)) : null,
			]);
		});
		const ListRows = component("ListRows", (attrs, slots) => h("div", { "data-stub": "ListRows" }, list(attrs.items).flatMap((item) => slots.default?.({ item }) ?? [])));
		return {
			generic,
			input,
			frappe: {
				Alert,
				Avatar: generic("Avatar"),
				Badge: generic("Badge"),
				Breadcrumbs: generic("Breadcrumbs"),
				Button,
				Dropdown,
				FormControl: input("FormControl"),
				PageHeader: generic("PageHeader"),
				PageHeaderBackButton: generic("PageHeaderBackButton"),
				PageHeaderMobile: generic("PageHeaderMobile"),
				Select: input("Select"),
				Skeleton: generic("Skeleton"),
				Switch,
				TabButtons,
				TextInput: input("TextInput"),
				Tooltip: generic("Tooltip"),
			},
			lists: {
				List: generic("List"),
				ListCell: generic("ListCell"),
				ListHeader: generic("ListHeader"),
				ListHeaderCell: generic("ListHeaderCell"),
				ListHeaderCellSort: generic("ListHeaderCellSort"),
				ListRow: generic("ListRow"),
				ListRows,
			},
			charts: { BarChart: generic("BarChart"), DonutChart: generic("DonutChart"), NumberCard: generic("NumberCard") },
		};
	};
	class ApiError extends Error {
		readonly status: number;
		readonly errors: string[];
		constructor(message: string, status: number, errors: string[] = []) {
			super(message);
			this.status = status;
			this.errors = errors;
		}
	}
	const unwrap = async (call: unknown): Promise<unknown> => await call;
	const toast = { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>(), info: vi.fn<(message: string) => void>() };
	const dialog = { danger: vi.fn<(options: Item) => void>(), confirm: vi.fn<(options: Item) => void>() };
	return { build, invoke, isRecord, seen, ApiError, unwrap, toast, dialog };
});

const api = vi.hoisted(() => ({ list: vi.fn<() => Promise<unknown>>() }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/charts", async () => kit.build(await import("vue")).charts);
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("../api", () => ({ ApiError: kit.ApiError, unwrap: kit.unwrap, admin: { workspaces: { $get: api.list } } }));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/DocumentLogDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("DocumentLogDialog") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../components/PrivacyNote.vue", async () => ({ default: kit.build(await import("vue")).generic("PrivacyNote") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

function documentOf(overrides: Partial<OrgDocument> = {}): OrgDocument {
	return {
		id: "d1",
		name: "Handbook.pdf",
		mediaType: "application/pdf",
		size: 2048,
		status: "ready",
		error: null,
		createdAt: "2026-12-01T10:00:00.000Z",
		pages: 10,
		progress: null,
		costUsd: 0.02,
		...overrides,
	};
}
function workspaceOf(overrides: Partial<OrgWorkspace> = {}): OrgWorkspace {
	return {
		id: "w1",
		slug: "hr policies",
		name: "HR Policies",
		description: "",
		icon: null,
		owner: { id: "u1", name: "", email: "ada.lovelace@example.com" },
		memberCount: 2,
		teamCount: 0,
		createdAt: "2026-11-01T10:00:00.000Z",
		updatedAt: "2026-12-01T10:00:00.000Z",
		documents: [
			documentOf(),
			documentOf({ id: "d2", name: "Broken.docx", status: "failed", error: "Could not read it", costUsd: null }),
			documentOf({ id: "d3", name: "Big.pdf", status: "reading", progress: { fraction: 0.5, stage: null } }),
		],
		costUsd: 0.02,
		dashboardCount: 0,
		dashboards: [],
		...overrides,
	};
}
function reportOf(overrides: Partial<WorkspacesReport> = {}): WorkspacesReport {
	return {
		org: [workspaceOf(), workspaceOf({ id: "w2", slug: "empty", name: "Empty", owner: { id: "", name: "", email: "" }, memberCount: 0, documents: [] })],
		private: { workspaces: 4, documents: { reading: 0, ready: 9, failed: 1 }, costUsd: 1.5, errors: [{ error: "Encrypted PDF", documents: 1 }, { error: "Too large", documents: 3 }], dashboardCount: 0 },
		...overrides,
	};
}
/** The same report with no document Indexing, so the page stops reading it again. */
const settled = () => reportOf({ org: [workspaceOf({ documents: [documentOf()] })] });

/** A promise the test settles by hand, to answer loads out of order. */
function deferred() {
	let resolve: (value: unknown) => void = () => undefined;
	let reject: (reason: unknown) => void = () => undefined;
	const promise = new Promise<unknown>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const button = (w: VueWrapper, label: string) => {
	const found = w.findAll("button").find((b) => b.text() === label || b.attributes("aria-label") === label || b.attributes("data-option") === label);
	if (!found) throw new Error(`No button ${label}`);
	return found;
};
/** A prop the page last gave the stub `name`. */
const attr = (name: string, key: string): unknown => kit.seen.get(name)?.[key];
/** Emits `event` from the stub `name`, as the real component would. */
const emit = (name: string, event: string, ...args: unknown[]): unknown => kit.invoke(attr(name, `on${event[0]?.toUpperCase() ?? ""}${event.slice(1)}`), ...args);
let wrapper: VueWrapper | undefined;
function open() {
	wrapper = mount(Workspaces, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const articles = (w: VueWrapper) => w.findAll('[data-slot="org-workspace"]');

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => {
	wrapper?.unmount();
	vi.useRealTimers();
});

describe("Workspaces page", () => {
	it("shows the loading frame, then the open workspaces, their documents and the private totals", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		expect(attr("NumberCard", "loading")).toBe(true);

		answer.resolve(settled());
		await flushPromises();
		const [first] = articles(w);
		expect(first?.attributes("aria-label")).toBe("HR Policies");
		expect(first?.text()).toContain("Ada Lovelace · 1 document · 2 people added");
		expect(w.find('[data-slot="private-workspaces"]').text()).toContain("Why documents failed");
		expect(w.find('[data-slot="private-errors"]').text()).toContain("Encrypted PDF");
		expect(w.find('[data-slot="private-errors"]').text()).toContain("1 document");
		expect(w.find('[data-slot="private-errors"]').text()).toContain("3 documents");
		expect(attr("NumberCard", "value")).toBe(1.5);
	});

	it("names an open workspace's Dashboards by title, and counts them in its line", async () => {
		const dashboards = [
			{ id: "d1", title: "Sales" },
			{ id: "d2", title: "Stock" },
		];
		api.list.mockResolvedValueOnce(reportOf({ org: [workspaceOf({ documents: [documentOf()], dashboardCount: 2, dashboards })] }));
		const w = open();
		await flushPromises();
		const [first] = articles(w);
		expect(first?.text()).toContain("Ada Lovelace · 1 document · 2 Dashboards · 2 people added");
		expect(first?.find('[data-slot="org-workspace-dashboards"]').text()).toBe("Dashboards: Sales, Stock");
	});

	it("shows each document's status, size, cost and error, and opens its log", async () => {
		vi.useFakeTimers();
		api.list.mockResolvedValue(reportOf());
		const w = open();
		await flushPromises();
		const [first, empty] = articles(w);
		expect(first?.text()).toContain("Ada Lovelace · 3 documents · 2 people added");
		expect(empty?.text()).toContain("Removed account · 0 documents");
		expect(empty?.text()).toContain("No documents yet.");
		expect(first?.find('[data-document="Broken.docx"]').text()).toContain("Could not read it");
		expect(first?.find('[data-document="Broken.docx"] .text-ink-red-6').exists()).toBe(true);
		expect(first?.find('[data-document="Big.pdf"]').text()).toContain("50%");
		expect(first?.find('[data-document="Broken.docx"]').text()).toContain("—");
		expect(button(w, "Open").exists()).toBe(true);

		await first?.find('[data-document="Big.pdf"]').trigger("click");
		expect(attr("DocumentLogDialog", "open")).toBe(true);
		expect(attr("DocumentLogDialog", "workspaceId")).toBe("w1");
		expect(attr("DocumentLogDialog", "document")).toEqual(documentOf({ id: "d3", name: "Big.pdf", status: "reading", progress: { fraction: 0.5, stage: null } }));
		emit("DocumentLogDialog", "update:open", false);
		await flushPromises();
		expect(attr("DocumentLogDialog", "open")).toBe(false);
	});

	it("reads the report again while a document is Indexing, ignores a failed read, and stops once none is", async () => {
		vi.useFakeTimers();
		api.list.mockResolvedValueOnce(reportOf());
		const w = open();
		await flushPromises();
		expect(api.list).toHaveBeenCalledOnce();

		api.list.mockRejectedValueOnce(new Error("Offline"));
		await vi.advanceTimersByTimeAsync(4000);
		expect(api.list).toHaveBeenCalledTimes(2);
		expect(w.text()).toContain("Big.pdf");

		api.list.mockResolvedValueOnce(settled());
		await vi.advanceTimersByTimeAsync(4000);
		expect(api.list).toHaveBeenCalledTimes(3);
		expect(w.text()).not.toContain("Big.pdf");

		await vi.advanceTimersByTimeAsync(20000);
		expect(api.list).toHaveBeenCalledTimes(3);
	});

	it("drops a read that answers after the page was left", async () => {
		vi.useFakeTimers();
		api.list.mockResolvedValueOnce(reportOf());
		const w = open();
		await flushPromises();
		const late = deferred();
		api.list.mockReturnValueOnce(late.promise);
		await vi.advanceTimersByTimeAsync(4000);
		w.unmount();
		wrapper = undefined;
		late.resolve(settled());
		await vi.advanceTimersByTimeAsync(20000);
		expect(api.list).toHaveBeenCalledTimes(2);
	});

	it("says no workspace is open to everyone, and shows no failure list without failures", async () => {
		api.list.mockResolvedValueOnce(reportOf({ org: [], private: { workspaces: 0, documents: { reading: 0, ready: 0, failed: 0 }, costUsd: 0, errors: [], dashboardCount: 0 } }));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No workspaces open to everyone yet");
		expect(w.find('[data-slot="private-errors"]').exists()).toBe(false);
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("The workspaces could not load."));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The workspaces could not load");
		expect(w.find('[data-slot="org-workspaces"]').exists()).toBe(false);
		api.list.mockResolvedValueOnce(settled());
		await button(w, "Try again").trigger("click");
		await flushPromises();
		expect(articles(w)).toHaveLength(1);
	});

	it("draws documents as a feed on a phone, and opens a log from a row", async () => {
		isMobile.value = true;
		vi.useFakeTimers();
		api.list.mockResolvedValue(reportOf());
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').exists()).toBe(true);
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		const feed = articles(w)[0]?.findAll('[data-stub="ListRow"]') ?? [];
		expect(feed).toHaveLength(3);
		expect(feed[1]?.text()).toContain("Could not read it");
		expect(feed[1]?.find('[data-slot="document-status"]').classes()).toContain("text-ink-red-6");
		expect(feed[2]?.find('[data-slot="document-status"]').classes()).toContain("text-ink-gray-6");
		await feed[0]?.trigger("click");
		expect(attr("DocumentLogDialog", "document")).toEqual(documentOf());
	});
});
