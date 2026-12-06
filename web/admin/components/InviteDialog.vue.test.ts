// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import InviteDialog from "./InviteDialog.vue";

type InviteBody = { json: { emails: string[]; note: string; dailyCredits: number | null; sendEmail: boolean } };

const mocks = vi.hoisted(() => ({
	toast: {
		success: vi.fn((_message: string) => undefined),
		warning: vi.fn((_message: string) => undefined),
		error: vi.fn((_message: string) => undefined),
	},
	post: vi.fn((_input: InviteBody) => Promise.resolve<unknown>({ invited: 1, notSent: [] })),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const Dialog = defineComponent({
		props: { open: Boolean, title: String },
		emits: ["update:open"],
		setup(props, { emit, slots }) {
			// The dismiss button stands for Escape or a click outside.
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
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		setup(props) {
			return () => h("button", { type: "button", "data-disabled": String(props.disabled), "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, Checkbox, Dialog, FormControl, toast: mocks.toast };
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { invites: { $post: mocks.post } },
}));
vi.mock("../store", () => ({ settings: { defaultDailyCredits: 50 } }));
vi.mock("../lib/format", () => ({ credits: (amount: number) => `${amount} credits` }));

function mountDialog(taken: string[] = []) {
	// Controlled, as by a parent's v-model that keeps it open: the fields stay to read.
	return mount(InviteDialog, { props: { open: true, taken, "onUpdate:open": () => undefined } });
}
type Wrapper = ReturnType<typeof mountDialog>;

const field = (wrapper: Wrapper, label: string) => wrapper.get(`[data-label="${label}"]`);
const inviteButton = (wrapper: Wrapper) => wrapper.findAll("button")[1]!;

afterEach(() => {
	vi.resetAllMocks();
});

describe("InviteDialog", () => {
	it("can't invite until there is an email, and says the default credits", () => {
		const wrapper = mountDialog();
		expect(field(wrapper, "Daily credits").text()).toContain("Empty: the default, 50 credits.");
		expect(inviteButton(wrapper).text()).toBe("Invite");
		expect(inviteButton(wrapper).attributes("data-disabled")).toBe("true");
	});

	it("names emails that are not addresses, then ones already invited", async () => {
		const wrapper = mountDialog(["ana@example.org"]);
		await field(wrapper, "Emails").get("input").setValue("ana@example.org, nope");
		expect(field(wrapper, "Emails").get("em").text()).toBe("Not an email address: nope");
		await field(wrapper, "Emails").get("input").setValue("ANA@example.org");
		expect(field(wrapper, "Emails").get("em").text()).toBe("Already invited: ana@example.org");
		expect(inviteButton(wrapper).attributes("data-disabled")).toBe("true");
	});

	it("checks daily credits are a whole number", async () => {
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org");
		await field(wrapper, "Daily credits").get("input").setValue("1.5");
		expect(field(wrapper, "Daily credits").get("em").text()).toBe("Enter a whole number, or leave it empty.");
		expect(inviteButton(wrapper).attributes("data-disabled")).toBe("true");
		await inviteButton(wrapper).trigger("click");
		expect(mocks.post).not.toHaveBeenCalled();
	});

	it("invites one person with their own credits and a note, then empties and closes", async () => {
		mocks.post.mockResolvedValueOnce({ invited: 1, notSent: [] });
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue(" Bo@Example.org ");
		await field(wrapper, "Note").get("input").setValue("  Sales  ");
		await field(wrapper, "Daily credits").get("input").setValue("20");
		await wrapper.get('input[type="checkbox"]').setValue(false);
		await inviteButton(wrapper).trigger("click");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { emails: ["bo@example.org"], note: "Sales", dailyCredits: 20, sendEmail: false } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Invited bo@example.org");
		expect(mocks.toast.warning).not.toHaveBeenCalled();
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(wrapper.emitted("invited")).toHaveLength(1);
		expect((field(wrapper, "Emails").get("input").element as HTMLInputElement).value).toBe("");
	});

	it("invites several people, without duplicates, and warns of emails not sent", async () => {
		mocks.post.mockResolvedValueOnce({ invited: 2, notSent: ["cy@example.org"] });
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org; cy@example.org bo@example.org");
		expect(inviteButton(wrapper).text()).toBe("Invite 2 people");
		await inviteButton(wrapper).trigger("click");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { emails: ["bo@example.org", "cy@example.org"], note: "", dailyCredits: null, sendEmail: true } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Invited 2 people");
		expect(mocks.toast.warning).toHaveBeenCalledWith("The email could not be sent to cy@example.org");
	});

	it("toasts a refusal and stays open", async () => {
		mocks.post.mockRejectedValueOnce(new Error("Only admins can invite."));
		const wrapper = mountDialog();
		await field(wrapper, "Emails").get("input").setValue("bo@example.org");
		await inviteButton(wrapper).trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("Only admins can invite.");
		expect(wrapper.emitted("invited")).toBeUndefined();
		expect(inviteButton(wrapper).attributes("data-loading")).toBe("false");
	});

	it("closes on Cancel", async () => {
		const wrapper = mountDialog();
		await wrapper.findAll("button")[0]!.trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = mountDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
