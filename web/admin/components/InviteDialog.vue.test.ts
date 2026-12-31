// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InviteDialog from "./InviteDialog.vue";

type InviteBody = {
	json: {
		emails: string[];
		note: string;
		dailyCredits: number | null;
		sendEmail: boolean;
		teams?: { id: string; role: "member" | "admin" }[];
		workspaces?: { id: string; access: "ask" | "edit" }[];
	};
};

const mocks = vi.hoisted(() => ({
	toast: {
		success: vi.fn((_message: string) => undefined),
		warning: vi.fn((_message: string) => undefined),
		error: vi.fn((_message: string) => undefined),
	},
	post: vi.fn((_input: InviteBody) => Promise.resolve<unknown>({ invited: 1, notSent: [] })),
	teamsGet: vi.fn(() => Promise.resolve<unknown>({ teams: [] })),
	workspacesGet: vi.fn(() => Promise.resolve<unknown>({ workspaces: [] })),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const Dialog = defineComponent({
		props: { open: Boolean, title: String },
		emits: ["update:open"],
		setup(props, { emit, slots }) {
			const dismiss = () => h("button", { type: "button", "data-dismiss": "", onClick: () => emit("update:open", false) });
			return () => (props.open ? h("section", { "data-title": props.title }, [slots.default?.(), dismiss()]) : null);
		},
	});
	const FormControl = defineComponent({
		props: { modelValue: { type: String, default: "" }, label: String, error: String, description: String },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("label", { "data-label": props.label }, [
					h("input", { value: props.modelValue, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) }),
					h("small", props.description),
					props.error ? h("em", props.error) : null,
				]);
		},
	});
	const Checkbox = defineComponent({
		props: { modelValue: Boolean, label: String },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("input", {
					type: "checkbox",
					"aria-label": props.label,
					checked: props.modelValue,
					onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).checked),
				});
		},
	});
	const Combobox = defineComponent({
		props: {
			modelValue: { type: String, default: null },
			options: { type: Array, default: () => [] },
			emptyText: String,
			placeholder: String,
		},
		emits: ["update:modelValue", "update:query"],
		setup(props, { emit }) {
			return () => {
				const groups = props.options as { group: string; options: { label: string; value: string; description?: string }[] }[];
				const flat = groups.flatMap((group) => group.options);
				return h("div", { "data-combobox": "" }, [
					...flat.map((opt) =>
						h(
							"button",
							{ type: "button", "data-pick": opt.value, onClick: () => emit("update:modelValue", opt.value) },
							`${opt.label}${opt.description ? ` (${opt.description})` : ""}`,
						),
					),
					flat.length === 0 ? h("span", { "data-empty": "" }, props.emptyText) : null,
				]);
			};
		},
	});
	const Dropdown = defineComponent({
		props: { options: { type: Array, default: () => [] } },
		setup(props, { slots }) {
			return () => {
				const groups = props.options as { options: { label: string; onClick?: () => void }[] }[];
				const items = groups.flatMap((group) => group.options);
				return h("div", { "data-dropdown": "" }, [
					slots.default?.(),
					...items.map((item) => h("button", { type: "button", "data-menu-item": item.label, onClick: () => item.onClick?.() }, item.label)),
				]);
			};
		},
	});
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		setup(props, { slots }) {
			return () => h("button", { type: "button", "data-disabled": String(props.disabled), "data-loading": String(props.loading) }, props.label ?? slots.default?.());
		},
	});
	return { Button, Checkbox, Combobox, Dialog, Dropdown, FormControl, toast: mocks.toast };
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { invites: { $post: mocks.post }, teams: { $get: mocks.teamsGet } },
	workspaces: { $get: mocks.workspacesGet },
}));
vi.mock("../store", () => ({ settings: { defaultDailyCredits: 50 } }));
vi.mock("../lib/format", () => ({ credits: (amount: number) => `${amount} credits` }));

function mountDialog(taken: string[] = []) {
	return mount(InviteDialog, { props: { open: true, taken, "onUpdate:open": () => undefined } });
}
type Wrapper = ReturnType<typeof mountDialog>;

const field = (wrapper: Wrapper, label: string) => wrapper.get(`[data-label="${label}"]`);
const actionButton = (wrapper: Wrapper, text: string) => {
	const found = wrapper.findAll("button").find((btn) => btn.text() === text);
	if (!found) throw new Error(`Button not found: ${text}`);
	return found;
};

beforeEach(() => {
	mocks.teamsGet.mockResolvedValue({ teams: [] });
	mocks.workspacesGet.mockResolvedValue({ workspaces: [] });
});

afterEach(() => {
	vi.resetAllMocks();
});

describe("InviteDialog", () => {
	it("can't invite until there is an email, and says the default credits", () => {
		const wrapper = mountDialog();
		expect(field(wrapper, "Daily credits").text()).toContain("Empty: the default, 50 credits.");
		const inviteBtn = actionButton(wrapper, "Invite");
		expect(inviteBtn.attributes("data-disabled")).toBe("true");
	});

	it("names emails that are not addresses, then ones already invited", async () => {
		const wrapper = mountDialog(["ana@example.org"]);
		await field(wrapper, "Emails").get("input").setValue("ana@example.org, nope");
		expect(field(wrapper, "Emails").get("em").text()).toBe("Not an email address: nope");
		await field(wrapper, "Emails").get("input").setValue("ANA@example.org");
		expect(field(wrapper, "Emails").get("em").text()).toBe("Already invited: ana@example.org");
		expect(actionButton(wrapper, "Invite").attributes("data-disabled")).toBe("true");
	});

	it("checks daily credits are a whole number", async () => {
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org");
		await field(wrapper, "Daily credits").get("input").setValue("1.5");
		expect(field(wrapper, "Daily credits").get("em").text()).toBe("Enter a whole number, or leave it empty.");
		expect(actionButton(wrapper, "Invite").attributes("data-disabled")).toBe("true");
		await actionButton(wrapper, "Invite").trigger("click");
		expect(mocks.post).not.toHaveBeenCalled();
	});

	it("invites one person with their own credits and a note, then empties and closes", async () => {
		mocks.post.mockResolvedValueOnce({ invited: 1, notSent: [] });
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue(" Bo@Example.org ");
		await field(wrapper, "Note").get("input").setValue("  Sales  ");
		await field(wrapper, "Daily credits").get("input").setValue("20");
		await wrapper.get('input[type="checkbox"]').setValue(false);
		await actionButton(wrapper, "Invite").trigger("click");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { emails: ["bo@example.org"], note: "Sales", dailyCredits: 20, sendEmail: false } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Invited bo@example.org");
		expect(mocks.toast.warning).not.toHaveBeenCalled();
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(wrapper.emitted("invited")).toHaveLength(1);
		expect((field(wrapper, "Emails").get("input").element as HTMLInputElement).value).toBe("");
	});

	it("assigns active teams and shareable workspaces with per-item role/access pickers", async () => {
		mocks.teamsGet.mockResolvedValueOnce({
			teams: [
				{ id: "t-hr", name: "HR", description: "", memberCount: 4, adminCount: 1, inviteCount: 0, archived: false },
				{ id: "t-old", name: "Archived Team", description: "", memberCount: 1, adminCount: 1, inviteCount: 0, archived: true },
			],
		});
		mocks.workspacesGet.mockResolvedValueOnce({
			workspaces: [
				{ id: "w-org", name: "Handbook", orgAccess: "ask", access: "edit" },
				{ id: "w-own", name: "Strategy", orgAccess: "none", access: "owner" },
				{ id: "w-ask", name: "Read Only", orgAccess: "none", access: "ask" },
			],
		});
		mocks.post.mockResolvedValueOnce({ invited: 1, notSent: [] });

		const wrapper = mountDialog();
		await flushPromises();

		// Archived teams and ask-only workspaces are excluded from the picker.
		expect(wrapper.find('[data-pick="team:t-hr"]').exists()).toBe(true);
		expect(wrapper.find('[data-pick="team:t-old"]').exists()).toBe(false);
		expect(wrapper.find('[data-pick="workspace:w-org"]').exists()).toBe(true);
		expect(wrapper.find('[data-pick="workspace:w-own"]').exists()).toBe(true);
		expect(wrapper.find('[data-pick="workspace:w-ask"]').exists()).toBe(false);

		// Pick team (defaults to Member) and switch to Team admin.
		await wrapper.get('[data-pick="team:t-hr"]').trigger("click");
		const teamRow = wrapper.get('[data-slot="invite-team"]');
		expect(teamRow.text()).toContain("HR");
		expect(teamRow.text()).toContain("Member");
		await teamRow.get('[data-menu-item="Team admin"]').trigger("click");

		// Pick both workspaces, change Handbook to Can edit, remove Strategy.
		await wrapper.get('[data-pick="workspace:w-org"]').trigger("click");
		await wrapper.get('[data-pick="workspace:w-own"]').trigger("click");
		const wsRows = wrapper.findAll('[data-slot="invite-workspace"]');
		expect(wsRows).toHaveLength(2);
		await wsRows[0]!.get('[data-menu-item="Can edit"]').trigger("click");
		await wsRows[1]!.get('[data-menu-item="Remove"]').trigger("click");
		expect(wrapper.findAll('[data-slot="invite-workspace"]')).toHaveLength(1);

		await field(wrapper, "Emails").get("input").setValue("priya@example.com");
		await actionButton(wrapper, "Invite").trigger("click");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({
			json: {
				emails: ["priya@example.com"],
				note: "",
				dailyCredits: null,
				sendEmail: true,
				teams: [{ id: "t-hr", role: "admin" }],
				workspaces: [{ id: "w-org", access: "edit" }],
			},
		});
		expect(wrapper.findAll('[data-slot="invite-team"]')).toHaveLength(0);
		expect(wrapper.findAll('[data-slot="invite-workspace"]')).toHaveLength(0);
	});

	it("invites several people, without duplicates, and warns of emails not sent", async () => {
		mocks.post.mockResolvedValueOnce({ invited: 2, notSent: ["cy@example.org"] });
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org; cy@example.org bo@example.org");
		const inviteBtn = actionButton(wrapper, "Invite 2 people");
		await inviteBtn.trigger("click");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { emails: ["bo@example.org", "cy@example.org"], note: "", dailyCredits: null, sendEmail: true } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Invited 2 people");
		expect(mocks.toast.warning).toHaveBeenCalledWith("The email could not be sent to cy@example.org");
	});

	it("toasts a refusal and stays open", async () => {
		mocks.post.mockRejectedValueOnce(new Error("Only admins can invite."));
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org");
		await actionButton(wrapper, "Invite").trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("Only admins can invite.");
		expect(wrapper.emitted("invited")).toBeUndefined();
		expect(actionButton(wrapper, "Invite").attributes("data-loading")).toBe("false");
	});

	it("marks a team archived and a workspace unshared meanwhile, which can only be removed", async () => {
		mocks.teamsGet.mockResolvedValueOnce({ teams: [{ id: "t-hr", name: "HR", memberCount: 4, archived: false }] });
		mocks.workspacesGet.mockResolvedValueOnce({ workspaces: [{ id: "w-org", name: "Handbook", orgAccess: "ask", access: "edit" }] });
		const wrapper = mountDialog();
		await flushPromises();
		await wrapper.get('[data-pick="team:t-hr"]').trigger("click");
		await wrapper.get('[data-pick="workspace:w-org"]').trigger("click");
		await field(wrapper, "Emails").get("input").setValue("bo@example.org");

		mocks.post.mockRejectedValueOnce(new Error("One or more selected teams are archived or no longer exist."));
		mocks.teamsGet.mockResolvedValueOnce({ teams: [{ id: "t-hr", name: "HR", memberCount: 4, archived: true }] });
		await actionButton(wrapper, "Invite").trigger("click");
		await flushPromises();

		const team = wrapper.get('[data-slot="invite-team"]');
		expect(team.text()).toContain("Archived or deleted");
		expect(wrapper.get('[data-slot="invite-workspace"]').text()).toContain("Can no longer be shared");
		await team.get("button").trigger("click");
		expect(wrapper.find('[data-slot="invite-team"]').exists()).toBe(false);
	});

	it("closes on Cancel", async () => {
		const wrapper = mountDialog();
		await actionButton(wrapper, "Cancel").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = mountDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
