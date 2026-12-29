// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamDetail } from "../api";
import AddTeamPeopleDialog from "./AddTeamPeopleDialog.vue";

type ComboItem = { type?: string; key?: string; label: string; value?: string; description?: string; onClick?: (ctx: { query: string }) => void };
type MenuItem = { label?: string; onClick?: () => void; options?: MenuItem[] };

const mocks = vi.hoisted(() => ({
	search: vi.fn((_input: { query: { q: string } }) => Promise.resolve<unknown>({ people: [] })),
	setRole: vi.fn((_input: unknown) => Promise.resolve<unknown>({ team: null })),
	invite: vi.fn((_input: unknown) => Promise.resolve<unknown>({ invited: true, team: null })),
	cancel: vi.fn(() => undefined),
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const Dialog = defineComponent({
		props: { open: Boolean, title: String },
		emits: ["update:open"],
		setup(props, { slots }) {
			return () => (props.open ? h("div", { "data-dialog": props.title }, slots.default?.()) : null);
		},
	});
	const Combobox = defineComponent({
		props: { modelValue: String, query: String, options: Array, loading: Boolean, emptyText: String, placeholder: String },
		emits: ["update:modelValue", "update:query", "update:open"],
		setup(props, { emit }) {
			return () =>
				h("div", { "data-combobox": "", "data-empty": props.emptyText, "data-loading": String(props.loading) }, [
					h("input", {
						"aria-label": props.placeholder,
						value: props.query,
						onInput: (event: Event) => emit("update:query", (event.target as HTMLInputElement).value),
					}),
					...(props.options as ComboItem[]).map((option) =>
						option.type === "custom"
							? h(
									"button",
									{ type: "button", "data-custom": option.key, onClick: () => option.onClick?.({ query: props.query ?? "" }) },
									`${option.label} ${option.description ?? ""}`.trim(),
								)
							: h("button", { type: "button", "data-option": option.value, onClick: () => emit("update:modelValue", option.value) }, `${option.label} <${option.description}>`),
					),
				]);
		},
	});
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		emits: ["click"],
		setup(props, { slots, attrs, emit }) {
			return () =>
				h(
					"button",
					{ type: "button", disabled: props.disabled, "aria-label": attrs["aria-label"], onClick: (event: Event) => emit("click", event) },
					props.label ?? slots.default?.(),
				);
		},
	});
	const flatten = (options: MenuItem[]): MenuItem[] => options.flatMap((item) => (Array.isArray(item.options) ? flatten(item.options) : [item]));
	const Dropdown = defineComponent({
		props: { options: Array },
		setup(props, { slots }) {
			return () =>
				h("div", { "data-dropdown": "" }, [
					slots.default?.(),
					...flatten((props.options as MenuItem[]) ?? []).map((option) =>
						h("button", { type: "button", "data-menu": option.label, onClick: () => option.onClick?.() }, option.label),
					),
				]);
		},
	});
	const simple = (name: string) =>
		defineComponent({
			props: { label: String },
			setup: (props) => () => h("span", { "data-stub": name }, props.label),
		});
	const debounce = (run: (text: string) => void) => Object.assign((text: string) => run(text), { cancel: mocks.cancel });
	return { Avatar: simple("Avatar"), Badge: simple("Badge"), Button, Combobox, Dialog, Dropdown, debounce, toast: mocks.toast };
});
vi.mock("../../api", () => ({ client: { api: { people: { $get: mocks.search } } } }));
vi.mock("../api", () => ({
	unwrap: async (call: Promise<unknown>) => await call,
	admin: {
		teams: {
			":id": {
				members: { ":userId": { $put: mocks.setRole } },
				invites: { $post: mocks.invite },
			},
		},
	},
}));

const ADA = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", role: "admin" as const, addedAt: "2026-11-01T10:00:00.000Z" };
const CLEO = { id: "u3", name: "Cleo Patel", email: "cleo@example.com" };
const DAN = { id: "u4", name: "", email: "dan@example.com" };

function teamOf(overrides: Partial<TeamDetail> = {}): TeamDetail {
	return {
		id: "t1",
		name: "Ops",
		description: "Operations",
		archived: false,
		createdAt: "2026-10-01T10:00:00.000Z",
		members: [ADA],
		invites: [{ email: "pending@example.com", role: "member", invitedBy: "Ada Lovelace", createdAt: "2026-12-01T10:00:00.000Z" }],
		grantCount: 0,
		canOrganise: true,
		canChangePeople: true,
		...overrides,
	};
}

let wrapper: VueWrapper | undefined;
function openDialog(team = teamOf()) {
	wrapper = mount(AddTeamPeopleDialog, { props: { open: true, team } });
	return wrapper;
}

const submitButton = (w: VueWrapper) => w.findAll("button").find((b) => /^Add( \d+ people)?$/.test(b.text()))!;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.search.mockResolvedValue({ people: [ADA, CLEO, DAN] });
});
afterEach(() => wrapper?.unmount());

describe("AddTeamPeopleDialog", () => {
	it("stages an existing person and a new email with per-person roles and submits both", async () => {
		const w = openDialog();
		await flushPromises();
		// Existing member Ada is excluded from options.
		expect(w.find('[data-option="u1"]').exists()).toBe(false);
		expect(w.find('[data-option="u3"]').exists()).toBe(true);

		await w.get('[data-option="u3"]').trigger("click");
		await w.get('input[aria-label="Search by name or enter an email"]').setValue("newcomer@example.com");
		await flushPromises();
		await w.get('[data-custom="add-typed-emails"]').trigger("click");

		// Promote the new email to Team admin.
		await w.get('[data-staged="newcomer@example.com"] [data-menu="Team admin"]').trigger("click");
		expect(submitButton(w).text()).toBe("Add 2 people");

		const afterFirst = teamOf({ members: [ADA, { ...CLEO, role: "member", addedAt: "2026-12-29T00:00:00.000Z" }] });
		const afterSecond = teamOf({
			members: afterFirst.members,
			invites: [...afterFirst.invites, { email: "newcomer@example.com", role: "admin", invitedBy: "Ada Lovelace", createdAt: "2026-12-29T00:00:00.000Z" }],
		});
		mocks.setRole.mockResolvedValueOnce({ team: afterFirst });
		mocks.invite.mockResolvedValueOnce({ invited: true, team: afterSecond });

		await submitButton(w).trigger("click");
		await flushPromises();

		expect(mocks.setRole).toHaveBeenCalledWith({ param: { id: "t1", userId: "u3" }, json: { role: "member" } });
		expect(mocks.invite).toHaveBeenCalledWith({ param: { id: "t1" }, json: { email: "newcomer@example.com", role: "admin" } });
		expect(w.emitted("updated")).toEqual([[afterSecond]]);
		expect(w.emitted("update:open")).toContainEqual([false]);
		expect(mocks.toast.success).toHaveBeenCalledWith("Added 1 person, invited 1");
	});

	it("submits a typed email directly when Add is clicked without picking the dropdown item", async () => {
		mocks.search.mockResolvedValue({ people: [] });
		const updated = teamOf();
		mocks.invite.mockResolvedValueOnce({ added: true, team: updated });
		const w = openDialog();
		await flushPromises();

		await w.get('input[aria-label="Search by name or enter an email"]').setValue("  Riya@Example.com ");
		await flushPromises();
		await submitButton(w).trigger("click");
		await flushPromises();

		expect(mocks.invite).toHaveBeenCalledWith({ param: { id: "t1" }, json: { email: "riya@example.com", role: "member" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Added riya@example.com as a member");
		expect(w.emitted("updated")).toEqual([[updated]]);
	});

	it("explains when a typed email is already a member or already invited", async () => {
		mocks.search.mockResolvedValue({ people: [] });
		const w = openDialog();
		await flushPromises();

		await w.get('input[aria-label="Search by name or enter an email"]').setValue("ada@example.com");
		await flushPromises();
		expect(w.get("[data-combobox]").attributes("data-empty")).toBe("ada@example.com is already in this team");

		await w.get('input[aria-label="Search by name or enter an email"]').setValue("pending@example.com");
		await flushPromises();
		expect(w.get("[data-combobox]").attributes("data-empty")).toBe("pending@example.com is already invited");
	});

	it("keeps a failed entry open with its error while emitting the partial success", async () => {
		const w = openDialog();
		await flushPromises();
		await w.get('[data-option="u3"]').trigger("click");
		await w.get('[data-option="u4"]').trigger("click");

		const afterCleo = teamOf({ members: [ADA, { ...CLEO, role: "member", addedAt: "2026-12-29T00:00:00.000Z" }] });
		mocks.setRole.mockResolvedValueOnce({ team: afterCleo }).mockRejectedValueOnce(new Error("This person is banned"));

		await submitButton(w).trigger("click");
		await flushPromises();

		expect(w.emitted("updated")).toEqual([[afterCleo]]);
		expect(w.emitted("update:open")).toBeUndefined();
		expect(w.find('[data-staged="cleo@example.com"]').exists()).toBe(false);
		expect(w.get('[data-staged="dan@example.com"]').text()).toContain("This person is banned");
		expect(mocks.toast.error).toHaveBeenCalledWith("This person is banned");
	});
});
