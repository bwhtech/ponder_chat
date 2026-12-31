// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonDetail } from "../api";
import { isMobile } from "../lib/viewport";
import { settings } from "../store";
import Person from "./Person.vue";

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

const api = vi.hoisted(() => ({
	get: vi.fn<(args: unknown) => Promise<unknown>>(),
	grant: vi.fn<(args: unknown) => Promise<unknown>>(),
	send: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
const router = vi.hoisted(() => ({ push: vi.fn<(to: unknown) => Promise<void>>() }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui/charts", async () => kit.build(await import("vue")).charts);
vi.mock("vue-router", () => ({ useRouter: () => router }));
vi.mock("../api", () => ({
	ApiError: kit.ApiError,
	unwrap: kit.unwrap,
	admin: { people: { ":id": { $get: api.get, grant: { $post: api.grant } } }, invites: { ":email": { send: { $post: api.send } } } },
}));
vi.mock("../store", async () => ({ settings: (await import("vue")).reactive({ defaultDailyCredits: 50, creditsPerUsd: 1000 }) }));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
// Each handler the page passes becomes a menu item named after it, so a test can run it.
vi.mock("../lib/actions", () => ({
	personActions: (person: unknown, handlers: Record<string, unknown>) =>
		Object.entries(handlers)
			.filter(([, handler]) => typeof handler === "function")
			.map(([label, handler]) => ({ label, onClick: () => kit.invoke(handler, person) })),
}));
vi.mock("../components/CreditsDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("CreditsDialog") }));
vi.mock("../components/ExtraCreditsDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("ExtraCreditsDialog") }));
vi.mock("../components/StatusBadge.vue", async () => ({ default: kit.build(await import("vue")).generic("StatusBadge") }));
vi.mock("../components/PrivacyNote.vue", async () => ({ default: kit.build(await import("vue")).generic("PrivacyNote") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

type Person = PersonDetail["person"];

function personOf(overrides: Partial<Person> = {}): Person {
	return {
		id: "u1",
		name: "Ada Lovelace",
		email: "ada@example.com",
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

function detailOf(person: Partial<Person> = {}, rest: Partial<Omit<PersonDetail, "person">> = {}): PersonDetail {
	const days = Array.from({ length: 10 }, (_, index) => ({ date: `2026-11-${String(index + 20).padStart(2, "0")}`, credits: index + 0.5, replies: index }));
	return {
		person: personOf(person),
		days,
		models: [{ model: "gpt", credits: 30 }],
		sessions: [{ device: "Firefox on Linux", lastUsed: "2026-12-05T10:00:00.000Z" }],
		chats: 4,
		pendingTeams: [],
		pendingWorkspaces: [],
		settings: { ...settings, defaultDailyCredits: 60 },
		...rest,
	};
}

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

let wrapper: VueWrapper | undefined;
function open(id = "u1") {
	wrapper = mount(Person, { props: { id }, global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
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

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
});
afterEach(() => wrapper?.unmount());

describe("Person page", () => {
	it("shows the loading frame, then the person with their usage and details", async () => {
		const answer = deferred();
		api.get.mockReturnValueOnce(answer.promise);
		const w = open("u 1");
		expect(w.find('[aria-busy="true"]').exists()).toBe(true);
		expect(w.text()).toContain("Users");
		expect(w.findAll("button").filter((b) => b.attributes("disabled") !== undefined)).toHaveLength(2);
		expect(api.get).toHaveBeenCalledWith({ param: { id: "u%201" } });

		answer.resolve(detailOf({ role: "admin", note: "Finance", invitedBy: "Grace" }));
		await flushPromises();
		expect(settings.defaultDailyCredits).toBe(60);
		const text = w.text();
		expect(text).toContain("Ada Lovelace");
		expect(text).toContain("ada@example.com");
		expect(text).toContain("Admin");
		expect(text).toContain("Credits by model");
		expect(text).toContain("Firefox on Linux");
		expect(text).toContain("Finance");
		expect(text).toContain("Grace");
		expect(text).toContain("(default)");
		expect(text).toContain("None");
		expect(text).toContain("Their chats are private. Admins see usage only.");
		expect(w.find('[data-stub="Alert"]').exists()).toBe(false);
	});

	it("draws the per-day chart's axis labels on every fourth day on desktop, every seventh on a phone", async () => {
		api.get.mockResolvedValue(detailOf());
		const w = open();
		await flushPromises();
		const interval = labelInterval(attr("BarChart", "xAxis"));
		expect(interval(9)).toBe(true);
		expect(interval(8)).toBe(false);
		expect(interval(5)).toBe(true);
		isMobile.value = true;
		await flushPromises();
		const phone = labelInterval(attr("BarChart", "xAxis"));
		expect(phone(2)).toBe(true);
		expect(phone(5)).toBe(false);
	});

	it("shows its own limit, extra credits today, a ban with its reason, and no sessions", async () => {
		api.get.mockResolvedValue(
			detailOf({ status: "banned", banReason: "Spam", banExpires: "2027-01-01T00:00:00.000Z", dailyCredits: 80, today: { used: 1, limit: 90, extra: 10 } }, { sessions: [] }),
		);
		const w = open();
		await flushPromises();
		const text = w.text();
		expect(text).toContain("Banned");
		expect(text).toContain("Reason: Spam.");
		expect(text).toContain("Until");
		expect(text).toContain("(own limit)");
		expect(text).toContain("+10");
		expect(text).toContain("Not signed in anywhere.");
	});

	it("says no reason was given for a ban without one", async () => {
		api.get.mockResolvedValue(detailOf({ status: "banned", banReason: "No reason" }));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No reason given.");
		expect(w.text()).not.toContain("Until");
	});

	it("shows an invite that has not been used, and emails it again", async () => {
		api.get.mockResolvedValue(detailOf({ status: "invited", invitedBy: "Grace", joinedAt: null, lastActive: null }));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("Hasn't signed in yet");
		expect(w.text()).toContain("by Grace. The invite doesn't expire.");
		expect(w.text()).not.toContain("Extra today");
		expect(w.text()).not.toContain("Signed in on");

		api.send.mockResolvedValueOnce({});
		await button(w, "Email the invite again").trigger("click");
		await flushPromises();
		expect(api.send).toHaveBeenCalledWith({ param: { email: "ada%40example.com" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Sent to ada@example.com");

		api.send.mockRejectedValueOnce(new Error("Mail is down"));
		await button(w, "Email the invite again").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Mail is down");
	});

	it("says the invite has no inviter when no one is named", async () => {
		api.get.mockResolvedValue(detailOf({ status: "invited", invitedBy: null }));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The invite doesn't expire.");
		expect(w.text()).not.toContain(" by ");
		expect(w.text()).not.toContain("Access on sign-in");
	});

	it("shows pending teams and workspaces for an invited person", async () => {
		api.get.mockResolvedValue(
			detailOf(
				{ status: "invited", invitedBy: "Grace", joinedAt: null, lastActive: null },
				{
					pendingTeams: [
						{ id: "t1", name: "Operations", role: "admin", archived: false },
						{ id: "t2", name: "Legacy", role: "member", archived: true },
					],
					pendingWorkspaces: [
						{ id: "w1", name: "Handbook", icon: null, access: "edit", orgAccess: "ask" },
						{ id: "w2", name: "Strategy", icon: null, access: "ask", orgAccess: "none" },
					],
				},
			),
		);
		const w = open("ada@example.com");
		await flushPromises();
		const text = w.text();
		expect(text).toContain("Access on sign-in");
		expect(text).toContain("Operations");
		expect(text).toContain("Team admin");
		expect(text).toContain("Legacy (archived)");
		expect(text).toContain("Member");
		expect(text).toContain("Handbook");
		expect(text).toContain("Org-wide workspace");
		expect(text).toContain("Can edit");
		expect(text).toContain("Strategy");
		expect(text).toContain("Can ask");
	});

	it("opens the credit dialogs, gives extra credits, and runs the menu's actions", async () => {
		api.get.mockResolvedValue(detailOf());
		const w = open();
		await flushPromises();

		await button(w, "Set daily credits").trigger("click");
		expect(attr("CreditsDialog", "open")).toBe(true);
		emit("CreditsDialog", "update:open", false);
		await flushPromises();
		expect(attr("CreditsDialog", "open")).toBe(false);

		await button(w, "openCredits").trigger("click");
		expect(attr("CreditsDialog", "open")).toBe(true);
		await button(w, "giveExtra").trigger("click");
		expect(attr("ExtraCreditsDialog", "open")).toBe(true);
		expect(attr("ExtraCreditsDialog", "suggested")).toBe(60);
		emit("ExtraCreditsDialog", "update:open", false);
		await flushPromises();
		expect(attr("ExtraCreditsDialog", "open")).toBe(false);

		api.grant.mockResolvedValueOnce({});
		await kit.invoke(attr("ExtraCreditsDialog", "submit"), 25);
		await flushPromises();
		expect(api.grant).toHaveBeenCalledWith({ param: { id: "u1" }, json: { credits: 25 } });
		expect(kit.toast.success).toHaveBeenCalledWith("Gave Ada Lovelace 25 extra credits for today");
		expect(api.get).toHaveBeenCalledTimes(2);

		emit("CreditsDialog", "saved");
		await flushPromises();
		expect(api.get).toHaveBeenCalledTimes(3);

		await button(w, "changed").trigger("click");
		await flushPromises();
		expect(api.get).toHaveBeenCalledTimes(4);

		await button(w, "removed").trigger("click");
		expect(router.push).toHaveBeenCalledWith("/people");
		await button(w, "activity").trigger("click");
		expect(router.push).toHaveBeenCalledWith({ path: "/activity", query: { person: "u1" } });
	});

	it("keeps the page and toasts when a reload after a change fails", async () => {
		api.get.mockResolvedValueOnce(detailOf());
		const w = open();
		await flushPromises();
		api.get.mockRejectedValueOnce(new Error("Offline"));
		await button(w, "changed").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
		expect(w.text()).toContain("Ada Lovelace");
	});

	it("says no one is here on a 404", async () => {
		api.get.mockRejectedValueOnce(new kit.ApiError("Not found", 404));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No one here");
		expect(w.text()).toContain("Not found");
		expect(button(w, "All people").attributes("data-route")).toBe("/people");
	});

	it("shows a failure, and tries again", async () => {
		api.get.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("This page could not load");
		expect(w.text()).toContain("Server down");
		expect(w.text()).toContain("Could not load");

		const again = deferred();
		api.get.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[aria-busy="true"]').exists()).toBe(true);
		again.resolve(detailOf());
		await flushPromises();
		expect(w.text()).toContain("Ada Lovelace");
	});

	it("drops an answer for a person no longer shown, success or failure", async () => {
		const first = deferred();
		const second = deferred();
		api.get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const w = open("u1");
		await w.setProps({ id: "u2" });
		first.resolve(detailOf({ name: "Old Person" }));
		await flushPromises();
		expect(w.text()).not.toContain("Old Person");
		second.resolve(detailOf({ name: "New Person" }));
		await flushPromises();
		expect(w.text()).toContain("New Person");

		const third = deferred();
		const fourth = deferred();
		api.get.mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise);
		await w.setProps({ id: "u3" });
		await w.setProps({ id: "u4" });
		third.reject(new Error("Late failure"));
		fourth.resolve(detailOf({ name: "Fourth" }));
		await flushPromises();
		expect(w.text()).toContain("Fourth");
		expect(kit.toast.error).not.toHaveBeenCalled();
	});

	it("draws the phone layout: header with back button and menu, details heading, privacy note at the end", async () => {
		isMobile.value = true;
		const answer = deferred();
		api.get.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="PageHeaderMobile"]').exists()).toBe(true);
		expect(w.text()).toContain("Details");
		answer.resolve(detailOf());
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Ada Lovelace");
		expect(w.find('[data-stub="PageHeaderBackButton"]').exists()).toBe(true);
		expect(button(w, "Actions").exists()).toBe(true);
		expect(w.text()).toContain("Details");
		expect(w.text()).toContain("Their chats are private.");
	});

	it("titles the phone header for a missing person and for a failure", async () => {
		isMobile.value = true;
		api.get.mockRejectedValueOnce(new kit.ApiError("Gone", 404));
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Not found");
		wrapper?.unmount();

		api.get.mockRejectedValueOnce(new Error("Down"));
		const failed = open();
		await flushPromises();
		expect(failed.find('[data-stub="PageHeaderMobile"]').text()).toContain("Could not load");
	});
});

/** The x axis's label filter, read from the BarChart's props. */
function labelInterval(xAxis: unknown): (index: number) => unknown {
	const options = kit.isRecord(xAxis) ? xAxis.echartOptions : undefined;
	const axisLabel = kit.isRecord(options) ? options.axisLabel : undefined;
	const interval = kit.isRecord(axisLabel) ? axisLabel.interval : undefined;
	return (index) => kit.invoke(interval, index);
}
