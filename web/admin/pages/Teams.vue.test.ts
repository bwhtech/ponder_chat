// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamSummary } from "../api";
import { isMobile } from "../lib/viewport";
import Teams from "./Teams.vue";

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
				setup:
					(_, { attrs, slots }) =>
					() => {
						const given = both(attrs);
						seen.set(name, given);
						return render(given, slots);
					},
			});
		const generic = (name: string) =>
			component(name, (attrs, slots) =>
				h(
					"div",
					{
						...data(attrs),
						class: attrs.class,
						"data-stub": name,
						"data-route": text(attrs.route),
						"aria-label": text(attrs["aria-label"]),
						onClick: (event: Event) => invoke(attrs.onClick, event),
					},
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
		const ListRows = component("ListRows", (attrs, slots) =>
			h(
				"div",
				{ "data-stub": "ListRows" },
				list(attrs.items).flatMap((item) => slots.default?.({ item }) ?? []),
			),
		);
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
/** The viewer's admin scope, made reactive when the store is mocked. */
const store = vi.hoisted(() => ({ state: { scope: "org" as string | null } }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("../api", () => ({ ApiError: kit.ApiError, unwrap: kit.unwrap, admin: { teams: { $get: api.list } } }));
vi.mock("../store", async () => {
	const { computed, reactive } = await import("vue");
	store.state = reactive(store.state);
	return { scope: computed(() => store.state.scope), guideTeams: { value: [] } };
});
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../components/TeamFormDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("TeamFormDialog") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

function teamOf(overrides: Partial<TeamSummary> = {}): TeamSummary {
	return { id: "t1", name: "HR", description: "People and Policies", memberCount: 12, adminCount: 2, inviteCount: 3, archived: false, ...overrides };
}
const TEAMS = [teamOf(), teamOf({ id: "t 2", name: "Legal", description: "", memberCount: 1, adminCount: 0, inviteCount: 0, archived: true })];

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
	wrapper = mount(Teams, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const rows = (w: VueWrapper) => w.findAll('[data-stub="ListRow"]');

beforeEach(() => {
	isMobile.value = false;
	store.state.scope = "org";
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("Teams page", () => {
	it("shows the loading frame, then a table of teams", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		answer.resolve({ teams: TEAMS });
		await flushPromises();
		expect(rows(w).map((row) => row.attributes("data-team"))).toEqual(["HR", "Legal"]);
		expect(rows(w)[0]?.text()).toContain("People and Policies");
		expect(rows(w)[1]?.text()).toContain("Archived");
		expect(rows(w)[1]?.text()).toContain("—");
		expect(rows(w)[1]?.find(".text-ink-amber-6").text()).toBe("0");
		expect(w.findAllComponents(RouterLinkStub).map((link) => link.props("to"))).toEqual(["/teams/t1", "/teams/t%202"]);
	});

	it("searches names and descriptions, and says when none match", async () => {
		api.list.mockResolvedValueOnce({ teams: TEAMS });
		const w = open();
		await flushPromises();
		const search = w.find('input[aria-label="Search teams"]');
		await search.setValue(" policies ");
		expect(rows(w).map((row) => row.attributes("data-team"))).toEqual(["HR"]);
		await search.setValue("legal");
		expect(rows(w).map((row) => row.attributes("data-team"))).toEqual(["Legal"]);
		await search.setValue("nothing");
		expect(w.text()).toContain("No teams match");
		expect(w.findAll("button").filter((b) => b.text() === "New team")).toHaveLength(1);
	});

	it("invites an org admin to make the first team", async () => {
		api.list.mockResolvedValueOnce({ teams: [] });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No teams yet");
		const buttons = w.findAll("button").filter((b) => b.text() === "New team");
		expect(buttons).toHaveLength(2);
		await buttons[1]?.trigger("click");
		expect(attr("TeamFormDialog", "open")).toBe(true);
		emit("TeamFormDialog", "update:open", false);
		await flushPromises();
		expect(attr("TeamFormDialog", "open")).toBe(false);
		await buttons[0]?.trigger("click");
		expect(attr("TeamFormDialog", "open")).toBe(true);
	});

	it("tells a team admin with no active team that there is none, with no New team", async () => {
		store.state.scope = "team";
		api.list.mockResolvedValueOnce({ teams: [] });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No teams to manage");
		expect(w.findAll("button").some((b) => b.text() === "New team")).toBe(false);
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The teams could not load");
		expect(w.text()).toContain("Server down");
		const again = deferred();
		api.list.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		again.resolve({ teams: TEAMS });
		await flushPromises();
		expect(rows(w)).toHaveLength(2);
	});

	it("draws a feed on a phone, with New team in the header for org admins", async () => {
		isMobile.value = true;
		api.list.mockResolvedValueOnce({ teams: TEAMS });
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		expect(rows(w).map((row) => row.attributes("data-route"))).toEqual(["/teams/t1", "/teams/t%202"]);
		expect(rows(w)[0]?.text()).toContain("12 members · 2 admins · 3 invited");
		expect(rows(w)[1]?.text()).toContain("1 member · 0 admins");
		expect(rows(w)[1]?.text()).toContain("Archived");
		await button(w, "New team").trigger("click");
		expect(attr("TeamFormDialog", "open")).toBe(true);
	});

	it("has no New team on a phone for a team admin", async () => {
		isMobile.value = true;
		store.state.scope = "team";
		api.list.mockResolvedValueOnce({ teams: TEAMS });
		const w = open();
		await flushPromises();
		expect(w.findAll("button").some((b) => b.attributes("aria-label") === "New team")).toBe(false);
	});
});
