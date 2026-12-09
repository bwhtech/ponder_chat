// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecidedRequest, PendingRequest } from "../api";
import { isMobile } from "../lib/viewport";
import { counts, refreshCounts } from "../store";
import Requests from "./Requests.vue";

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

const api = vi.hoisted(() => ({
	list: vi.fn<() => Promise<unknown>>(),
	approve: vi.fn<(args: unknown) => Promise<unknown>>(),
	decline: vi.fn<(args: unknown) => Promise<unknown>>(),
}));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("../api", () => ({
	ApiError: kit.ApiError,
	unwrap: kit.unwrap,
	admin: { requests: { $get: api.list, ":id": { approve: { $post: api.approve }, decline: { $post: api.decline } } } },
}));
vi.mock("../store", async () => ({
	counts: (await import("vue")).reactive({ pendingRequests: 0, invited: 0 }),
	refreshCounts: vi.fn<() => Promise<void>>(async () => undefined),
}));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/CreditBar.vue", async () => ({ default: kit.build(await import("vue")).generic("CreditBar") }));
vi.mock("../components/ExtraCreditsDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("ExtraCreditsDialog") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

const ADA = { id: "u 1", name: "Ada Lovelace", email: "ada@example.com" };
const GRACE = { id: "u2", name: "Grace Hopper", email: "grace@example.com" };

function pendingOf(overrides: Partial<PendingRequest> = {}): PendingRequest {
	return { id: 11, createdAt: "2026-12-05T10:00:00.000Z", person: ADA, today: { used: 50, limit: 50 }, dailyLimit: 40, week: 47.3, ...overrides };
}
function decidedOf(overrides: Partial<DecidedRequest> = {}): DecidedRequest {
	return {
		id: 21,
		createdAt: "2026-12-01T10:00:00.000Z",
		status: "approved",
		credits: 25,
		decidedAt: "2026-12-01T11:00:00.000Z",
		person: GRACE,
		decidedBy: "Admin One",
		...overrides,
	};
}
const REPORT = { pending: [pendingOf()], decided: [decidedOf(), decidedOf({ id: 22, status: "declined", credits: null, person: ADA })] };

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
	wrapper = mount(Requests, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const sections = (w: VueWrapper) => w.findAll("section");

beforeEach(() => {
	isMobile.value = false;
	counts.pendingRequests = 0;
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("Requests page", () => {
	it("shows the loading frame, then requests waiting and answered", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		expect(w.text()).toContain("Waiting for an answer");
		expect(w.text()).toContain("Credits today");

		answer.resolve(REPORT);
		await flushPromises();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(false);
		const [waiting, answered] = sections(w);
		expect(waiting?.text()).toContain("Ada Lovelace");
		expect(waiting?.text()).toContain("ada@example.com");
		expect(waiting?.text()).toContain("47.3");
		expect(w.findAllComponents(RouterLinkStub).map((link) => link.props("to"))).toContain("/people/u%201");
		expect(answered?.text()).toContain("Answered, last 30 days");
		expect(answered?.text()).toContain("Approved");
		expect(answered?.text()).toContain("Declined");
		expect(answered?.text()).toContain("+25");
		expect(answered?.text()).toContain("—");
		expect(answered?.text()).toContain("Admin One");
		expect(answered?.findAll('[data-stub="ListRow"]').map((row) => row.attributes("data-route"))).toEqual(["/people/u2", "/people/u%201"]);
	});

	it("says no requests are waiting, and hides the answered section when it is empty", async () => {
		api.list.mockResolvedValueOnce({ pending: [], decided: [] });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No requests waiting");
		expect(w.text()).not.toContain("Waiting for an answer");
		expect(w.text()).not.toContain("Answered, last 30 days");
	});

	it("keeps the heading when only answered requests are left", async () => {
		api.list.mockResolvedValueOnce({ pending: [], decided: [decidedOf({ credits: null })] });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("Waiting for an answer");
		expect(w.text()).toContain("No requests waiting");
		expect(w.text()).toContain("+0");
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The requests could not load");
		expect(w.text()).toContain("Server down");
		expect(w.text()).toContain("Waiting for an answer");

		const again = deferred();
		api.list.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		again.resolve(REPORT);
		await flushPromises();
		expect(w.text()).toContain("Ada Lovelace");
	});

	it("approves a request with extra credits for today", async () => {
		api.list.mockResolvedValue(REPORT);
		const w = open();
		await flushPromises();
		expect(attr("ExtraCreditsDialog", "suggested")).toBe(1);

		await button(w, "Approve").trigger("click");
		expect(attr("ExtraCreditsDialog", "open")).toBe(true);
		expect(attr("ExtraCreditsDialog", "title")).toBe("Approve Ada Lovelace's request");
		expect(attr("ExtraCreditsDialog", "suggested")).toBe(40);

		api.approve.mockResolvedValueOnce({});
		await kit.invoke(attr("ExtraCreditsDialog", "submit"), 30);
		await flushPromises();
		expect(api.approve).toHaveBeenCalledWith({ param: { id: "11" }, json: { credits: 30 } });
		expect(kit.toast.success).toHaveBeenCalledWith("Gave Ada Lovelace 30 extra credits for today");
		expect(refreshCounts).toHaveBeenCalledOnce();
		expect(api.list).toHaveBeenCalledTimes(2);

		emit("ExtraCreditsDialog", "update:open", false);
		await flushPromises();
		expect(attr("ExtraCreditsDialog", "open")).toBe(false);
	});

	it("declines a request after asking", async () => {
		api.list.mockResolvedValue(REPORT);
		const w = open();
		await flushPromises();
		await button(w, "Decline").trigger("click");
		const options = kit.dialog.confirm.mock.calls[0]?.[0];
		expect(options?.title).toBe("Decline Ada Lovelace's request?");
		api.decline.mockResolvedValueOnce({});
		await kit.invoke(options?.onConfirm);
		await flushPromises();
		expect(api.decline).toHaveBeenCalledWith({ param: { id: "11" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Declined Ada Lovelace's request");
		expect(refreshCounts).toHaveBeenCalledOnce();
	});

	it("loads again when the sidebar count changes, keeps the lists when that fails, and drops a late answer", async () => {
		api.list.mockResolvedValueOnce(REPORT);
		const w = open();
		await flushPromises();

		api.list.mockRejectedValueOnce(new Error("Offline"));
		counts.pendingRequests = 2;
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
		expect(w.text()).toContain("Ada Lovelace");

		const older = deferred();
		const newer = deferred();
		api.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		counts.pendingRequests = 3;
		await flushPromises();
		counts.pendingRequests = 4;
		await flushPromises();
		newer.resolve({ pending: [pendingOf({ person: GRACE })], decided: [] });
		older.reject(new Error("Too late"));
		await flushPromises();
		expect(sections(w)[0]?.text()).toContain("Grace Hopper");
		expect(kit.toast.error).toHaveBeenCalledOnce();

		const late = deferred();
		const latest = deferred();
		api.list.mockReturnValueOnce(late.promise).mockReturnValueOnce(latest.promise);
		counts.pendingRequests = 5;
		await flushPromises();
		counts.pendingRequests = 6;
		await flushPromises();
		latest.resolve({ pending: [], decided: [] });
		await flushPromises();
		late.resolve(REPORT);
		await flushPromises();
		expect(w.text()).toContain("No requests waiting");
	});

	it("draws one request a row on a phone, with its buttons under the numbers", async () => {
		isMobile.value = true;
		api.list.mockResolvedValue(REPORT);
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').exists()).toBe(true);
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		const [waiting, answered] = sections(w);
		expect(waiting?.text()).toContain("47.3 credits in the last 7 days");
		expect(answered?.text()).toContain("+25 credits");
		expect(answered?.text()).toContain("No credits");
		expect(answered?.text()).toContain("Admin One,");

		await button(w, "Approve").trigger("click");
		expect(attr("ExtraCreditsDialog", "open")).toBe(true);
		await button(w, "Decline").trigger("click");
		expect(kit.dialog.confirm).toHaveBeenCalledOnce();
	});
});
