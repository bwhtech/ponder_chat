// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../api";
import { isMobile } from "../lib/viewport";
import { refreshCounts, settings } from "../store";
import People from "./People.vue";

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
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("../api", () => ({ ApiError: kit.ApiError, unwrap: kit.unwrap, admin: { people: { $get: api.list } } }));
vi.mock("../store", async () => ({
	settings: (await import("vue")).reactive({ defaultDailyCredits: 50, creditsPerUsd: 1000 }),
	refreshCounts: vi.fn<() => Promise<void>>(async () => undefined),
}));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
// Each handler the page passes becomes a menu item named after it, so a test can run it.
vi.mock("../lib/actions", () => ({
	personActions: (person: unknown, handlers: Record<string, unknown>) =>
		Object.entries(handlers)
			.filter(([, handler]) => typeof handler === "function")
			.map(([label, handler]) => ({ label, onClick: () => kit.invoke(handler, person) })),
}));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/CreditBar.vue", async () => ({ default: kit.build(await import("vue")).generic("CreditBar") }));
vi.mock("../components/CreditsDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("CreditsDialog") }));
vi.mock("../components/InviteDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("InviteDialog") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../components/StatusBadge.vue", async () => ({ default: kit.build(await import("vue")).generic("StatusBadge") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

function personOf(overrides: Partial<Person> = {}): Person {
	return {
		id: "u1",
		name: "Ada Lovelace",
		email: "Ada@example.com",
		role: "user",
		status: "active",
		note: "",
		invitedAt: "2026-11-01T10:00:00.000Z",
		invitedBy: null,
		joinedAt: "2026-11-02T10:00:00.000Z",
		lastActive: "2026-12-05T10:00:00.000Z",
		dailyCredits: null,
		banReason: null,
		banExpires: null,
		today: { used: 12, limit: 50, extra: 0 },
		week: 40,
		microsoft: false,
		...overrides,
	};
}
const PEOPLE = [
	personOf(),
	personOf({ id: "u2", name: "Grace Hopper", email: "grace@example.com", role: "admin", note: "Finance", week: 90, lastActive: "2026-12-01T10:00:00.000Z", today: { used: 50, limit: 50, extra: 0 } }),
	personOf({ id: "bob@example.com", name: "Bob", email: "bob@example.com", status: "invited", week: 0, lastActive: null, joinedAt: null }),
	personOf({ id: "u4", name: "Mallory", email: "mallory@example.com", status: "banned", week: 5, lastActive: "2026-11-20T10:00:00.000Z" }),
];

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
	wrapper = mount(People, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const names = (w: VueWrapper) => w.findAll('[data-stub="ListRow"] span.truncate.text-base').map((node) => node.text());
const sortHeader = (w: VueWrapper, label: string) => {
	const found = w.findAll('[data-stub="ListHeaderCellSort"]').find((node) => node.text() === label);
	if (!found) throw new Error(`No sort header ${label}`);
	return found;
};

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("People page", () => {
	it("shows the loading frame, then everyone, the last active first, with counts on the tabs", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		expect(w.find('[data-tab="all"]').text()).toBe("All");

		answer.resolve({ people: PEOPLE, settings: { ...settings, defaultDailyCredits: 70 } });
		await flushPromises();
		expect(settings.defaultDailyCredits).toBe(70);
		expect(names(w)).toEqual(["Ada Lovelace", "Grace Hopper", "Mallory", "Bob"]);
		expect(w.find('[data-tab="all"]').text()).toBe("All4");
		expect(w.find('[data-tab="active"]').text()).toBe("Active2");
		expect(w.find('[data-tab="invited"]').text()).toBe("Invited1");
		expect(w.find('[data-tab="admins"]').text()).toBe("Admins1");
		expect(w.find('[data-tab="banned"]').text()).toBe("Banned1");
		expect(w.text()).toContain("grace@example.com · Finance");
		expect(w.text()).toContain("Not signed in");
		expect(w.findAllComponents(RouterLinkStub).map((link) => link.props("to"))).toContain("/people/bob%40example.com");
		expect(attr("InviteDialog", "taken")).toEqual(["ada@example.com", "grace@example.com", "bob@example.com", "mallory@example.com"]);
	});

	it("sorts by the last 7 days and by last active, each way", async () => {
		api.list.mockResolvedValue({ people: PEOPLE, settings });
		const w = open();
		await flushPromises();

		await sortHeader(w, "Last active").trigger("click");
		expect(names(w)).toEqual(["Bob", "Mallory", "Grace Hopper", "Ada Lovelace"]);
		await sortHeader(w, "Last 7 days").trigger("click");
		expect(names(w)).toEqual(["Grace Hopper", "Ada Lovelace", "Mallory", "Bob"]);
		expect(attr("ListHeaderCellSort", "direction")).toBeNull();
		await sortHeader(w, "Last 7 days").trigger("click");
		expect(names(w)).toEqual(["Bob", "Mallory", "Ada Lovelace", "Grace Hopper"]);
		await sortHeader(w, "Last 7 days").trigger("click");
		expect(names(w)).toEqual(["Grace Hopper", "Ada Lovelace", "Mallory", "Bob"]);
	});

	it("filters by tab and searches names, emails and notes, with an empty state for each", async () => {
		api.list.mockResolvedValue({ people: PEOPLE, settings });
		const w = open();
		await flushPromises();

		await w.find('[data-tab="admins"]').trigger("click");
		expect(names(w)).toEqual(["Grace Hopper"]);
		await w.find('[data-tab="active"]').trigger("click");
		expect(names(w)).toEqual(["Ada Lovelace", "Grace Hopper"]);
		await w.find('[data-tab="all"]').trigger("click");

		const search = w.find('input[aria-label="Search people"]');
		await search.setValue(" FINANCE ");
		expect(names(w)).toEqual(["Grace Hopper"]);
		await search.setValue("nobody at all");
		expect(w.text()).toContain("No one matches");
		await search.setValue("");
	});

	it("says what each empty tab means", async () => {
		api.list.mockResolvedValue({ people: [personOf()], settings });
		const w = open();
		await flushPromises();
		await w.find('[data-tab="banned"]').trigger("click");
		expect(w.text()).toContain("No one is banned");
		await w.find('[data-tab="invited"]').trigger("click");
		expect(w.text()).toContain("No invites waiting");
		await w.find('[data-tab="admins"]').trigger("click");
		expect(w.text()).toContain("No people yet");
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The people could not load");
		expect(w.text()).toContain("Server down");
		expect(w.find('[data-stub="TabButtons"]').exists()).toBe(false);

		const again = deferred();
		api.list.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		again.resolve({ people: PEOPLE, settings });
		await flushPromises();
		expect(names(w)).toHaveLength(4);
	});

	it("invites people, sets credits from a row's menu, and loads again after a change", async () => {
		api.list.mockResolvedValue({ people: [personOf()], settings });
		const w = open();
		await flushPromises();

		await button(w, "Invite people").trigger("click");
		expect(attr("InviteDialog", "open")).toBe(true);
		emit("InviteDialog", "update:open", false);
		emit("InviteDialog", "invited");
		await flushPromises();
		expect(attr("InviteDialog", "open")).toBe(false);
		expect(api.list).toHaveBeenCalledTimes(2);
		expect(refreshCounts).toHaveBeenCalledOnce();

		await button(w, "openCredits").trigger("click");
		expect(attr("CreditsDialog", "open")).toBe(true);
		expect(attr("CreditsDialog", "person")).toEqual(personOf());
		emit("CreditsDialog", "update:open", false);
		emit("CreditsDialog", "saved");
		await flushPromises();
		expect(attr("CreditsDialog", "open")).toBe(false);
		expect(api.list).toHaveBeenCalledTimes(3);

		await button(w, "changed").trigger("click");
		await flushPromises();
		expect(api.list).toHaveBeenCalledTimes(4);
	});

	it("keeps the list when a reload fails, and drops a late answer", async () => {
		api.list.mockResolvedValueOnce({ people: [personOf()], settings });
		const w = open();
		await flushPromises();

		api.list.mockRejectedValueOnce(new Error("Offline"));
		await button(w, "changed").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
		expect(names(w)).toEqual(["Ada Lovelace"]);

		const older = deferred();
		const newer = deferred();
		api.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		await button(w, "changed").trigger("click");
		await button(w, "changed").trigger("click");
		newer.resolve({ people: [personOf({ name: "Newest" })], settings });
		await flushPromises();
		older.resolve({ people: [personOf({ name: "Oldest" })], settings });
		await flushPromises();
		expect(names(w)).toEqual(["Newest"]);

		const late = deferred();
		const latest = deferred();
		api.list.mockReturnValueOnce(late.promise).mockReturnValueOnce(latest.promise);
		await button(w, "changed").trigger("click");
		await button(w, "changed").trigger("click");
		latest.resolve({ people: [personOf({ name: "Final" })], settings });
		late.reject(new Error("Too late"));
		await flushPromises();
		expect(names(w)).toEqual(["Final"]);
		expect(kit.toast.error).toHaveBeenCalledOnce();
	});

	it("draws a feed on a phone, with today's credits for active people and a badge for the rest", async () => {
		isMobile.value = true;
		api.list.mockResolvedValue({ people: PEOPLE, settings });
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').exists()).toBe(true);
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		expect(w.findAll('[data-stub="ListRow"]').map((row) => row.attributes("data-route"))).toEqual(["/people/u1", "/people/u2", "/people/u4", "/people/bob%40example.com"]);
		expect(w.text()).toContain("Not signed in yet");
		expect(w.text()).toContain("Active");
		expect(w.findAll(".text-ink-red-6").map((node) => node.text())).toEqual(["50"]);
		expect(w.findAll('[data-stub="StatusBadge"]')).toHaveLength(2);
		expect(w.findAll('[data-stub="Badge"]')).toHaveLength(1);

		await button(w, "Invite people").trigger("click");
		expect(attr("InviteDialog", "open")).toBe(true);
	});
});
