// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillDetail, SkillSummary } from "../api";
import { isMobile } from "../lib/viewport";
import Skills from "./Skills.vue";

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
	get: vi.fn<(args: unknown) => Promise<unknown>>(),
	enable: vi.fn<(args: unknown) => Promise<unknown>>(),
	remove: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
const router = vi.hoisted(() => ({ push: vi.fn<(to: unknown) => Promise<void>>() }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/list", async () => kit.build(await import("vue")).lists);
vi.mock("vue-router", () => ({ useRouter: () => router }));
vi.mock("../api", () => ({
	ApiError: kit.ApiError,
	unwrap: kit.unwrap,
	admin: { skills: { $get: api.list, ":id": { $get: api.get, $delete: api.remove, enabled: { $put: api.enable } } } },
}));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../components/AccountMenu.vue", async () => ({ default: kit.build(await import("vue")).generic("AccountMenu") }));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../components/NewSkillDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("NewSkillDialog") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

function skillOf(overrides: Partial<SkillSummary> = {}): SkillSummary {
	return { id: 1, name: "meeting-notes", description: "Notes from a meeting", automatic: true, enabled: true, updatedAt: "2026-12-01T10:00:00.000Z", updatedBy: "Grace", ...overrides };
}
const SKILLS = [
	skillOf(),
	skillOf({ id: 2, name: "tone", description: "Write in our Voice", automatic: false, updatedBy: null }),
	skillOf({ id: 3, name: "old-skill", description: "Retired", enabled: false }),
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
	wrapper = mount(Skills, { global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const names = (w: VueWrapper) => w.findAll('[data-stub="ListRows"] p.font-mono, [data-stub="ListRows"] span.font-mono').map((node) => node.text());

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("Skills page", () => {
	it("loads the skills into a table, with counts on the filters", async () => {
		const answer = deferred();
		api.list.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		expect(w.text()).toContain("Skill");

		answer.resolve({ skills: SKILLS });
		await flushPromises();
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(false);
		expect(names(w)).toEqual(["$meeting-notes", "$tone", "$old-skill"]);
		expect(w.text()).toContain("Automatic 1");
		expect(w.text()).toContain("When asked 1");
		expect(w.text()).toContain("Off 1");
		expect(w.text()).toContain("Grace");
		expect(w.findAll('[data-stub="Tooltip"]').map((t) => t.find('[data-attr="text"]').text())).toEqual([
			"Ponder uses it when the description fits. People can also type its name.",
			"Only when someone types its name in a message.",
			"Ponder uses it when the description fits. People can also type its name.",
		]);
	});

	it("filters by kind and searches names and descriptions", async () => {
		api.list.mockResolvedValue({ skills: SKILLS });
		const w = open();
		await flushPromises();

		await w.find('[data-tab="automatic"]').trigger("click");
		expect(names(w)).toEqual(["$meeting-notes"]);
		await w.find('[data-tab="asked"]').trigger("click");
		expect(names(w)).toEqual(["$tone"]);
		await w.find('[data-tab="off"]').trigger("click");
		expect(names(w)).toEqual(["$old-skill"]);
		await w.find('[data-tab="all"]').trigger("click");

		await w.find('input[aria-label="Search skills"]').setValue("  VOICE ");
		expect(names(w)).toEqual(["$tone"]);
		await w.find('input[aria-label="Search skills"]').setValue("notes");
		expect(names(w)).toEqual(["$meeting-notes"]);
		await w.find('input[aria-label="Search skills"]').setValue("nothing like it");
		expect(names(w)).toEqual([]);
		expect(w.text()).toContain("No skills match");
		expect(w.text()).toContain("Try another filter or search.");
		expect(w.findAll("button").some((b) => b.text() === "New skill" && b.element.closest('[data-stub="EmptyState"]'))).toBe(false);
	});

	it("shows no counts while a kind has none", async () => {
		api.list.mockResolvedValue({ skills: [skillOf()] });
		const w = open();
		await flushPromises();
		expect(w.find('[data-tab="asked"]').text()).toBe("When asked");
		expect(w.find('[data-tab="off"]').text()).toBe("Off");
	});

	it("invites the first skill when there are none, and opens the dialog for a new one", async () => {
		api.list.mockResolvedValue({ skills: [] });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No skills yet");
		expect(w.find('[data-stub="TabButtons"]').exists()).toBe(false);
		const buttons = w.findAll("button").filter((b) => b.text() === "New skill");
		expect(buttons).toHaveLength(2);
		await buttons[1]?.trigger("click");
		expect(attr("NewSkillDialog", "open")).toBe(true);
		expect(attr("NewSkillDialog", "from")).toBeNull();
		emit("NewSkillDialog", "update:open", false);
		await flushPromises();
		expect(attr("NewSkillDialog", "open")).toBe(false);
	});

	it("shows a failure to load, and tries again", async () => {
		api.list.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The skills could not load");
		expect(w.text()).toContain("Server down");

		const again = deferred();
		api.list.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[data-stub="ListSkeleton"]').exists()).toBe(true);
		again.resolve({ skills: SKILLS });
		await flushPromises();
		expect(names(w)).toHaveLength(3);
	});

	it("turns a skill on and off at once, and goes back when the save fails", async () => {
		api.list.mockResolvedValue({ skills: SKILLS.map((skill) => ({ ...skill })) });
		const w = open();
		await flushPromises();

		api.enable.mockResolvedValueOnce({});
		await button(w, "Old skill on for everyone").trigger("click");
		await flushPromises();
		expect(api.enable).toHaveBeenCalledWith({ param: { id: "3" }, json: { enabled: true } });
		expect(kit.toast.success).toHaveBeenCalledWith("Old skill is on for everyone");
		expect(api.list).toHaveBeenCalledTimes(2);

		api.enable.mockResolvedValueOnce({});
		await button(w, "Meeting notes on for everyone").trigger("click");
		await flushPromises();
		expect(kit.toast.success).toHaveBeenCalledWith("Meeting notes is off");

		api.list.mockResolvedValue({ skills: [skillOf({ enabled: true })] });
		api.enable.mockRejectedValueOnce(new Error("No access"));
		await button(w, "Meeting notes on for everyone").trigger("click");
		expect(button(w, "Meeting notes on for everyone").attributes("aria-checked")).toBe("false");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("No access");
	});

	it("keeps the list and toasts when a reload fails", async () => {
		api.list.mockResolvedValueOnce({ skills: [skillOf()] });
		const w = open();
		await flushPromises();
		api.enable.mockResolvedValueOnce({});
		api.list.mockRejectedValueOnce(new Error("Offline"));
		await button(w, "Meeting notes on for everyone").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
		expect(names(w)).toEqual(["$meeting-notes"]);
	});

	it("drops an older answer that comes after a newer one, success or failure", async () => {
		api.list.mockResolvedValueOnce({ skills: [skillOf()] });
		const w = open();
		await flushPromises();
		const older = deferred();
		const newer = deferred();
		api.enable.mockResolvedValue({});
		api.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		await button(w, "Meeting notes on for everyone").trigger("click");
		await flushPromises();
		await button(w, "Meeting notes on for everyone").trigger("click");
		await flushPromises();
		newer.resolve({ skills: [skillOf({ name: "newest" })] });
		await flushPromises();
		older.resolve({ skills: [skillOf({ name: "oldest" })] });
		await flushPromises();
		expect(names(w)).toEqual(["$newest"]);

		const late = deferred();
		const latest = deferred();
		api.list.mockReturnValueOnce(late.promise).mockReturnValueOnce(latest.promise);
		await button(w, "Newest on for everyone").trigger("click");
		await flushPromises();
		await button(w, "Newest on for everyone").trigger("click");
		await flushPromises();
		latest.resolve({ skills: [skillOf({ name: "final" })] });
		late.reject(new Error("Too late"));
		await flushPromises();
		expect(names(w)).toEqual(["$final"]);
		expect(kit.toast.error).not.toHaveBeenCalled();
	});

	it("edits, duplicates and deletes from a row's menu", async () => {
		api.list.mockResolvedValue({ skills: [skillOf()] });
		const w = open();
		await flushPromises();

		await button(w, "Edit").trigger("click");
		expect(router.push).toHaveBeenCalledWith("/skills/1");

		const copy: SkillDetail = { ...skillOf(), body: "Steps", source: "---\nname: meeting-notes\n---\nSteps" };
		api.get.mockResolvedValueOnce(copy);
		await button(w, "Duplicate").trigger("click");
		await flushPromises();
		expect(api.get).toHaveBeenCalledWith({ param: { id: "1" } });
		expect(attr("NewSkillDialog", "open")).toBe(true);
		expect(attr("NewSkillDialog", "from")).toEqual(copy);
		emit("NewSkillDialog", "update:open", false);

		api.get.mockRejectedValueOnce(new Error("Gone"));
		await button(w, "Duplicate").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Gone");

		await button(w, "Delete").trigger("click");
		expect(kit.dialog.danger).toHaveBeenCalledOnce();
		const options = kit.dialog.danger.mock.calls[0]?.[0];
		expect(options?.title).toBe("Delete Meeting notes?");
		api.remove.mockResolvedValueOnce({});
		await kit.invoke(options?.onConfirm);
		expect(api.remove).toHaveBeenCalledWith({ param: { id: "1" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Deleted Meeting notes");

		await button(w, "New skill").trigger("click");
		expect(attr("NewSkillDialog", "from")).toBeNull();
	});

	it("draws a feed on a phone, with a switch that does not open the row", async () => {
		isMobile.value = true;
		api.list.mockResolvedValue({ skills: SKILLS.map((skill) => ({ ...skill })) });
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').exists()).toBe(true);
		expect(w.find('[data-stub="AccountMenu"]').exists()).toBe(true);
		expect(names(w)).toEqual(["$meeting-notes", "$tone", "$old-skill"]);
		expect(w.findAll('[data-stub="ListRow"]').map((row) => row.attributes("data-route"))).toEqual(["/skills/1", "/skills/2", "/skills/3"]);
		expect(w.text()).toContain("When asked");

		api.enable.mockResolvedValueOnce({});
		await button(w, "Tone on for everyone").trigger("click");
		await flushPromises();
		expect(api.enable).toHaveBeenCalledWith({ param: { id: "2" }, json: { enabled: false } });

		const cell = w.findAll('[data-stub="ListCell"]').find((node) => node.find('[data-stub="Switch"]').exists());
		await cell?.trigger("click");

		await button(w, "New skill").trigger("click");
		expect(attr("NewSkillDialog", "open")).toBe(true);
	});
});
