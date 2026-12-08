// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Activity as ActivityEvent } from "../api";
import { isMobile } from "../lib/viewport";
import Activity from "./Activity.vue";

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

const api = vi.hoisted(() => ({ list: vi.fn<(args: unknown) => Promise<unknown>>() }));
/** The route the page reads ?person= from: made reactive when vue-router is mocked. */
const nav = vi.hoisted(() => ({ route: { query: {} as Record<string, string | string[] | undefined> } }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("vue-router", async () => {
	const { reactive } = await import("vue");
	nav.route = reactive(nav.route);
	return { useRoute: () => nav.route };
});
vi.mock("../api", () => ({ ApiError: kit.ApiError, unwrap: kit.unwrap, admin: { activity: { $get: api.list } } }));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../lib/activity", () => ({
	describe: (event: { action: string }) => ({ text: `Did ${event.action}`, details: event.action === "credits" ? ["From 10", "to 20"] : [] }),
}));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

const ADMIN = { id: "a1", name: "Admin One", email: "admin@example.com" };
const ADA = { id: "u1", name: "Ada Lovelace", email: "ada@example.com" };

function eventOf(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
	return { id: 1, at: "2026-12-05T10:00:00.000Z", actor: ADMIN, action: "credits", target: ADA, before: null, after: null, ...overrides };
}
const page = (events: ActivityEvent[], next: number | null = null, person: typeof ADA | null = null) => ({ events, next, person });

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
	wrapper = mount(Activity, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const links = (w: VueWrapper) => w.findAllComponents(RouterLinkStub).map((link) => link.props("to"));

beforeEach(() => {
	isMobile.value = false;
	nav.route.query = {};
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("Activity page", () => {
	it("shows the column names while loading, then the events, and pages on", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		expect(w.text()).toContain("What");
		expect(api.list).toHaveBeenCalledWith({ query: { person: undefined, before: undefined } });

		answer.resolve(page([eventOf(), eventOf({ id: 2, action: "settings", target: null })], 2));
		await flushPromises();
		expect(w.text()).toContain("Did credits");
		expect(w.text()).toContain("From 10 · to 20");
		expect(w.text()).toContain("Did settings");
		expect(w.text()).toContain("—");
		expect(links(w)).toEqual([
			{ path: "/activity", query: { person: "u1" } },
			{ path: "/activity", query: { person: "a1" } },
			{ path: "/activity", query: { person: "a1" } },
		]);
		expect(attr("Tooltip", "text")).toMatch(/, /);

		const more = deferred();
		api.list.mockReturnValueOnce(more.promise);
		await button(w, "Load more").trigger("click");
		expect(api.list).toHaveBeenLastCalledWith({ query: { person: undefined, before: "2" } });
		more.resolve(page([eventOf({ id: 3, action: "invite" })]));
		await flushPromises();
		expect(w.text()).toContain("Did invite");
		expect(w.findAll("button").some((b) => b.text() === "Load more")).toBe(false);
	});

	it("keeps the rows and toasts when the next page fails", async () => {
		api.list.mockResolvedValueOnce(page([eventOf()], 1));
		const w = open();
		await flushPromises();
		api.list.mockRejectedValueOnce(new Error("Offline"));
		await button(w, "Load more").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
		expect(w.text()).toContain("Did credits");
		expect(w.findAll("button").some((b) => b.text() === "Load more")).toBe(true);
	});

	it("filters by person, with their name, a link to their profile, and drops the last person's late pages", async () => {
		api.list.mockResolvedValueOnce(page([eventOf()], 1));
		const w = open();
		await flushPromises();

		const more = deferred();
		api.list.mockReturnValueOnce(more.promise);
		await button(w, "Load more").trigger("click");

		const first = deferred();
		api.list.mockReturnValueOnce(first.promise);
		nav.route.query = { person: "u1" };
		await flushPromises();
		expect(w.text()).toContain("…");
		more.resolve(page([eventOf({ id: 9, action: "stale" })]));
		first.resolve(page([], null, ADA));
		await flushPromises();
		expect(api.list).toHaveBeenLastCalledWith({ query: { person: "u1", before: undefined } });
		expect(w.text()).not.toContain("Did stale");
		expect(w.text()).toContain("Ada Lovelace");
		expect(button(w, "Open profile").attributes("data-route")).toBe("/people/u1");
		expect(w.text()).toContain("No activity");
		expect(w.text()).toContain("No admin has changed anything for this person");
	});

	it("drops a first load overtaken by another, whether it succeeds or fails", async () => {
		const older = deferred();
		const newer = deferred();
		api.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		nav.route.query = { person: "u1" };
		const w = open();
		nav.route.query = { person: "u2" };
		await flushPromises();
		newer.resolve(page([eventOf({ action: "newest" })], null, { ...ADA, id: "u2", name: "Grace Hopper", email: "" }));
		older.reject(new Error("Too late"));
		await flushPromises();
		expect(w.text()).toContain("Did newest");
		expect(w.text()).not.toContain("could not load");
		expect(w.findAll("button").some((b) => b.text() === "Open profile")).toBe(false);

		const late = deferred();
		const latest = deferred();
		api.list.mockReturnValueOnce(late.promise).mockReturnValueOnce(latest.promise);
		nav.route.query = { person: "u3" };
		await flushPromises();
		nav.route.query = {};
		await flushPromises();
		latest.resolve(page([]));
		late.resolve(page([eventOf({ action: "late" })]));
		await flushPromises();
		expect(w.text()).toContain("No activity yet");
		expect(w.text()).not.toContain("Did late");
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The activity could not load");
		expect(w.text()).toContain("Server down");
		api.list.mockResolvedValueOnce(page([eventOf()]));
		await button(w, "Try again").trigger("click");
		await flushPromises();
		expect(w.text()).toContain("Did credits");
	});

	it("draws one event a row on a phone, with the account menu or a back button", async () => {
		isMobile.value = true;
		api.list.mockResolvedValueOnce(page([eventOf(), eventOf({ id: 2, action: "settings", target: null })]));
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Activity");
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		expect(w.text()).toContain("From 10 · to 20");
		expect(w.text()).toContain("By Admin One");
		expect(links(w)).toEqual([{ path: "/activity", query: { person: "u1" } }]);

		api.list.mockResolvedValueOnce(page([], null, ADA));
		nav.route.query = { person: "u1" };
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Ada Lovelace");
		expect(w.find('[data-stub="PageHeaderBackButton"]').exists()).toBe(true);
		expect(w.text()).toContain("No activity");
	});

	it("titles a filter for someone not found as Activity", async () => {
		isMobile.value = true;
		nav.route.query = { person: "ghost" };
		api.list.mockResolvedValueOnce(page([]));
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"] [data-attr="title"]').text()).toBe("Activity");
	});
});
