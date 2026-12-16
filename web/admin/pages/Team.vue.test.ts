// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamDetail, TeamMember } from "../api";
import { isMobile } from "../lib/viewport";
import Team from "./Team.vue";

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
	get: vi.fn<(args: unknown) => Promise<unknown>>(),
	setRole: vi.fn<(args: unknown) => Promise<unknown>>(),
	removeMember: vi.fn<(args: unknown) => Promise<unknown>>(),
	invite: vi.fn<(args: unknown) => Promise<unknown>>(),
	cancelInvite: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
const router = vi.hoisted(() => ({ push: vi.fn<(to: unknown) => Promise<void>>(async () => undefined) }));
/** The handlers the page last gave teamActions, to run them as Archive, Restore or Delete would. */
const organiser = vi.hoisted(() => ({ handlers: {} as Record<string, unknown> }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("vue-router", () => ({ useRouter: () => router }));
vi.mock("../api", () => ({
	ApiError: kit.ApiError,
	unwrap: kit.unwrap,
	admin: {
		teams: {
			":id": {
				$get: api.get,
				members: { ":userId": { $put: api.setRole, $delete: api.removeMember } },
				invites: { $post: api.invite, ":email": { $delete: api.cancelInvite } },
			},
		},
	},
}));
vi.mock("../store", async () => {
	const { ref } = await import("vue");
	return { viewer: ref({ user: { id: "u9" } }), scope: ref("org"), askViewer: async () => undefined };
});
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../lib/team-actions", () => ({
	teamActions: (team: Record<string, unknown>, handlers: Record<string, unknown>) => {
		organiser.handlers = handlers;
		if (team.canOrganise !== true) return [];
		return [
			{ label: "Rename here", icon: "lucide-archive", onClick: () => kit.invoke(handlers.shown, { ...team, name: "Renamed team" }) },
			{ label: "Delete team", icon: "lucide-trash-2", theme: "red", onClick: () => kit.invoke(handlers.deleted) },
		];
	},
}));
vi.mock("../components/ListSkeleton.vue", async () => ({ default: kit.build(await import("vue")).generic("ListSkeleton") }));
vi.mock("../components/PersonSearch.vue", async () => ({ default: kit.build(await import("vue")).generic("PersonSearch") }));
vi.mock("../components/TeamFormDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("TeamFormDialog") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

const ADA: TeamMember = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", role: "admin", addedAt: "2026-11-01T10:00:00.000Z" };
const BOB: TeamMember = { id: "u2", name: "", email: "bob@example.com", role: "member", addedAt: "2026-11-02T10:00:00.000Z" };

function teamOf(overrides: Partial<TeamDetail> = {}): TeamDetail {
	return {
		id: "t1",
		name: "HR",
		description: "People and policies",
		archived: false,
		createdAt: "2026-10-01T10:00:00.000Z",
		members: [ADA, BOB],
		invites: [{ email: "new@example.com", role: "admin", invitedBy: "Ada Lovelace", createdAt: "2026-12-01T10:00:00.000Z" }],
		grantCount: 0,
		canOrganise: true,
		canChangePeople: true,
		...overrides,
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
function open(id = "t1") {
	wrapper = mount(Team, { props: { id }, global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const emailInput = (w: VueWrapper) => w.find('input[aria-label="Email to add or invite"]');
const memberMenu = (w: VueWrapper, email: string, label: string) => {
	const found = w.find(`[data-member="${email}"] [data-option="${label}"]`);
	if (!found.exists()) throw new Error(`No ${label} for ${email}`);
	return found;
};

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
	organiser.handlers = {};
});
afterEach(() => wrapper?.unmount());

describe("Team page", () => {
	it("shows the loading frame, then the team with its members and invites", async () => {
		const answer = deferred();
		api.get.mockReturnValueOnce(answer.promise);
		const w = open("t 1");
		expect(w.find('[aria-busy="true"]').exists()).toBe(true);
		expect(w.findComponent(RouterLinkStub).props("to")).toBe("/teams");
		expect(api.get).toHaveBeenCalledWith({ param: { id: "t%201" } });

		answer.resolve({ team: teamOf() });
		await flushPromises();
		const text = w.text();
		expect(text).toContain("HR");
		expect(text).toContain("People and policies");
		expect(text).toContain("2 members · 1 team admin");
		expect(text).toContain("Add people");
		expect(text).toContain("bob@example.com");
		expect(text).toContain("Invited by Ada Lovelace");
		expect(w.findAll('[data-member]')).toHaveLength(2);
		expect(w.find('[data-invite="new@example.com"]').text()).toContain("Team admin");
		expect(attr("PersonSearch", "exclude")).toEqual(["u1", "u2"]);
		expect(w.findAll("button").map((b) => b.text())).toEqual(expect.arrayContaining(["Edit", "Rename here", "Delete team"]));
	});

	it("adds a picked person with the role chosen", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();

		await w.find('input[aria-label="Role for the people you add"]').setValue("admin");
		const added = teamOf({ members: [ADA, BOB, { ...BOB, id: "u3", name: "Cleo", email: "cleo@example.com" }] });
		api.setRole.mockResolvedValueOnce({ team: added });
		emit("PersonSearch", "pick", { id: "u3", name: "Cleo", email: "cleo@example.com" });
		await flushPromises();
		expect(api.setRole).toHaveBeenCalledWith({ param: { id: "t1", userId: "u3" }, json: { role: "admin" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Added Cleo as a team admin");
		expect(w.findAll('[data-member]')).toHaveLength(3);

		api.setRole.mockRejectedValueOnce(new Error("Not allowed"));
		emit("PersonSearch", "pick", { id: "u4", name: "Dan", email: "dan@example.com" });
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Not allowed");
	});

	it("changes roles and removes members from their menus", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();

		api.setRole.mockResolvedValueOnce({ team: teamOf({ members: [{ ...ADA, role: "member" }, BOB] }) });
		await memberMenu(w, "ada@example.com", "Make member").trigger("click");
		await flushPromises();
		expect(api.setRole).toHaveBeenCalledWith({ param: { id: "t1", userId: "u1" }, json: { role: "member" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Ada Lovelace is now a member");

		api.setRole.mockResolvedValueOnce({ team: teamOf() });
		await memberMenu(w, "bob@example.com", "Make team admin").trigger("click");
		await flushPromises();
		expect(api.setRole).toHaveBeenLastCalledWith({ param: { id: "t1", userId: "u2" }, json: { role: "admin" } });

		api.removeMember.mockResolvedValueOnce({ team: teamOf({ members: [ADA] }) });
		await memberMenu(w, "bob@example.com", "Remove from team").trigger("click");
		await flushPromises();
		expect(api.removeMember).toHaveBeenCalledWith({ param: { id: "t1", userId: "u2" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Removed Bob from the team");
		expect(w.findAll('[data-member]')).toHaveLength(1);

		api.removeMember.mockRejectedValueOnce(new Error("Last admin"));
		await memberMenu(w, "ada@example.com", "Remove from team").trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Last admin");
	});

	it("leaves for the teams list when a change takes the team away from the viewer", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();
		api.removeMember.mockResolvedValueOnce({ team: null });
		await memberMenu(w, "ada@example.com", "Remove from team").trigger("click");
		await flushPromises();
		expect(router.push).toHaveBeenCalledWith("/teams");
	});

	it("adds or invites by email, and does nothing for an empty email", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();

		await w.find("form").trigger("submit");
		expect(api.invite).not.toHaveBeenCalled();

		await emailInput(w).setValue("  cleo@example.com ");
		api.invite.mockResolvedValueOnce({ added: true, team: teamOf() });
		await w.find("form").trigger("submit");
		await flushPromises();
		expect(api.invite).toHaveBeenCalledWith({ param: { id: "t1" }, json: { email: "cleo@example.com", role: "member" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Added cleo@example.com as a member");
		expect(emailInput(w).element).toHaveProperty("value", "");

		await emailInput(w).setValue("dan@example.com");
		const answer = deferred();
		api.invite.mockReturnValueOnce(answer.promise);
		await w.find("form").trigger("submit");
		await w.find("form").trigger("submit");
		expect(api.invite).toHaveBeenCalledTimes(2);
		answer.resolve({ invited: true, team: teamOf() });
		await flushPromises();
		expect(kit.toast.success).toHaveBeenCalledWith("Invited dan@example.com as a member");

		await emailInput(w).setValue("eve@example.com");
		api.invite.mockRejectedValueOnce(new Error("Bad email"));
		await w.find("form").trigger("submit");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Bad email");
		expect(emailInput(w).element).toHaveProperty("value", "eve@example.com");
	});

	it("cancels an invite", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();

		api.cancelInvite.mockResolvedValueOnce({ team: teamOf({ invites: [] }) });
		await w.find('[data-invite="new@example.com"] [data-option="Cancel invite"]').trigger("click");
		await flushPromises();
		expect(api.cancelInvite).toHaveBeenCalledWith({ param: { id: "t1", email: "new%40example.com" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Cancelled the invite for new@example.com");
		expect(w.text()).not.toContain("Invited by");

		api.get.mockResolvedValueOnce({ team: teamOf() });
		await w.setProps({ id: "t2" });
		await flushPromises();
		api.cancelInvite.mockRejectedValueOnce(new Error("Already gone"));
		await w.find('[data-invite="new@example.com"] [data-option="Cancel invite"]').trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Already gone");
	});

	it("drops a change's answer that comes after a move to another team", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();
		const answer = deferred();
		api.setRole.mockReturnValueOnce(answer.promise);
		await memberMenu(w, "bob@example.com", "Make team admin").trigger("click");

		api.get.mockResolvedValueOnce({ team: teamOf({ id: "t2", name: "Finance" }) });
		await w.setProps({ id: "t2" });
		await flushPromises();
		answer.resolve({ team: teamOf({ name: "Stale HR" }) });
		await flushPromises();
		expect(w.text()).toContain("Finance");
		expect(w.text()).not.toContain("Stale HR");
	});

	it("edits the team, and runs its organise actions", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();

		await button(w, "Edit").trigger("click");
		expect(attr("TeamFormDialog", "open")).toBe(true);
		emit("TeamFormDialog", "update:open", false);
		emit("TeamFormDialog", "saved", teamOf({ name: "People team" }));
		await flushPromises();
		expect(attr("TeamFormDialog", "open")).toBe(false);
		expect(w.find("h1").text()).toBe("People team");

		await button(w, "Rename here").trigger("click");
		await flushPromises();
		expect(w.find("h1").text()).toBe("Renamed team");

		await button(w, "Delete team").trigger("click");
		expect(router.push).toHaveBeenCalledWith("/teams");
	});

	it("leaves another page alone when a delete answers after the team page was left", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();
		const { deleted, shown } = organiser.handlers;
		w.unmount();
		wrapper = undefined;
		kit.invoke(deleted);
		kit.invoke(shown, teamOf());
		expect(router.push).not.toHaveBeenCalled();
	});

	it("shows an archived team as read only, without description or people controls", async () => {
		api.get.mockResolvedValueOnce({ team: teamOf({ archived: true, description: "", members: [], invites: [], canChangePeople: false, canOrganise: false }) });
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("Archived");
		expect(w.text()).toContain("Restore it to change it.");
		expect(w.text()).toContain("No one in this team");
		expect(w.find("#add-people").exists()).toBe(false);
		expect(w.findAll("button").some((b) => b.text() === "Edit")).toBe(false);
	});

	it("says there is no such team on a 404", async () => {
		api.get.mockRejectedValueOnce(new kit.ApiError("Not found", 404));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("No such team");
		expect(w.text()).toContain("Not found");
		expect(button(w, "All teams").attributes("data-route")).toBe("/teams");
	});

	it("shows a failure to load, tries again, and drops a late answer for another team", async () => {
		api.get.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("This team could not load");
		expect(w.text()).toContain("Could not load");

		const again = deferred();
		api.get.mockReturnValueOnce(again.promise);
		await button(w, "Try again").trigger("click");
		expect(w.find('[aria-busy="true"]').exists()).toBe(true);
		again.resolve({ team: teamOf() });
		await flushPromises();
		expect(w.find("h1").text()).toBe("HR");

		const older = deferred();
		const newer = deferred();
		api.get.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		await w.setProps({ id: "t2" });
		await w.setProps({ id: "t3" });
		older.reject(new Error("Too late"));
		newer.resolve({ team: teamOf({ name: "Legal" }) });
		await flushPromises();
		expect(w.find("h1").text()).toBe("Legal");
		expect(kit.toast.error).not.toHaveBeenCalled();
	});

	it("draws the phone header with the team's actions in a menu", async () => {
		isMobile.value = true;
		api.get.mockResolvedValueOnce({ team: teamOf() });
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("HR");
		await button(w, "Edit team").trigger("click");
		expect(attr("TeamFormDialog", "open")).toBe(true);
		expect(w.find('[data-option="Delete team"]').exists()).toBe(true);
	});

	it("has no phone menu for a team the viewer cannot organise", async () => {
		isMobile.value = true;
		api.get.mockResolvedValueOnce({ team: teamOf({ canOrganise: false }) });
		const w = open();
		await flushPromises();
		expect(button(w, "Actions for Ada Lovelace").exists()).toBe(true);
		expect(w.findAll("button").some((b) => b.attributes("aria-label") === "Team actions")).toBe(false);
	});

	it("titles the phone header for a missing team and for a failure", async () => {
		isMobile.value = true;
		api.get.mockRejectedValueOnce(new kit.ApiError("Gone", 404));
		const w = open();
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Not found");
		w.unmount();

		api.get.mockRejectedValueOnce(new Error("Down"));
		const failed = open();
		await flushPromises();
		expect(failed.find('[data-stub="PageHeaderMobile"]').text()).toContain("Could not load");
	});
});
