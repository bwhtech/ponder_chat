// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../api";
import CreditsDialog from "./CreditsDialog.vue";

type CreditsPut = { param: { id: string }; json: { credits: number | null } };

const mocks = vi.hoisted(() => ({
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
	put: vi.fn((_input: CreditsPut) => Promise.resolve<unknown>({})),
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
	const RadioGroup = defineComponent({
		props: { modelValue: String },
		emits: ["update:modelValue"],
		setup(props, { emit, slots }) {
			return () =>
				h("fieldset", { "data-value": props.modelValue }, [
					slots.default?.(),
					h("button", { type: "button", "data-pick": "default", onClick: () => emit("update:modelValue", "default") }),
					h("button", { type: "button", "data-pick": "custom", onClick: () => emit("update:modelValue", "custom") }),
				]);
		},
	});
	const Radio = defineComponent({
		props: { value: String, label: String },
		setup(props) {
			return () => h("span", { "data-radio": props.value }, props.label);
		},
	});
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label, disabled: props.disabled, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, Dialog, FormControl, Radio, RadioGroup, toast: mocks.toast };
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { people: { ":id": { "daily-credits": { $put: mocks.put } } } },
}));
vi.mock("../store", () => ({ settings: { defaultDailyCredits: 50, creditsPerUsd: 1000 } }));
vi.mock("../lib/format", () => ({ credits: (amount: number) => `${amount} credits`, creditValue: (perUsd: number) => `$${1 / perUsd}` }));

const person = (dailyCredits: number | null): Person => ({ id: "u/1", name: "Ana", dailyCredits }) as unknown as Person;

async function openDialog(who: Person | null) {
	const wrapper = mount(CreditsDialog, { props: { open: false, person: who } });
	await wrapper.setProps({ open: true });
	return wrapper;
}
type Wrapper = Awaited<ReturnType<typeof openDialog>>;

const save = (wrapper: Wrapper) => wrapper.get('[data-button="Save"]');
const amount = (wrapper: Wrapper) => wrapper.get('[data-label="Credits a day"] input');

afterEach(() => {
	vi.resetAllMocks();
});

describe("CreditsDialog", () => {
	it("starts on the default for a person without their own limit", async () => {
		const wrapper = await openDialog(person(null));
		expect(wrapper.get("section").attributes("data-title")).toBe("Daily credits for Ana");
		expect(wrapper.get("fieldset").attributes("data-value")).toBe("default");
		expect(wrapper.get('[data-radio="default"]').text()).toBe("Default (50 credits a day)");
		expect(wrapper.find('[data-label="Credits a day"]').exists()).toBe(false);
	});

	it("saves the default as null, then closes and emits saved", async () => {
		const wrapper = await openDialog(person(null));
		await save(wrapper).trigger("click");
		await flushPromises();
		expect(mocks.put).toHaveBeenCalledWith({ param: { id: "u%2F1" }, json: { credits: null } });
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(mocks.toast.success).toHaveBeenCalledWith("Daily credits saved for Ana");
		expect(wrapper.emitted("saved")).toHaveLength(1);
	});

	it("starts on a person's own limit, checks it, and saves a number", async () => {
		const wrapper = await openDialog(person(120));
		expect(wrapper.get("fieldset").attributes("data-value")).toBe("custom");
		expect((amount(wrapper).element as HTMLInputElement).value).toBe("120");
		expect(wrapper.get('[data-label="Credits a day"]').text()).toContain("1 credit = $0.001");

		await amount(wrapper).setValue("-1");
		expect(wrapper.get("em").text()).toBe("Enter a whole number, 0 or more.");
		expect(save(wrapper).attributes("disabled")).toBeDefined();
		await amount(wrapper).setValue("");
		expect(wrapper.get("em").text()).toBe("Enter a whole number, 0 or more.");

		await amount(wrapper).setValue("75");
		await save(wrapper).trigger("click");
		await flushPromises();
		expect(mocks.put).toHaveBeenCalledWith({ param: { id: "u%2F1" }, json: { credits: 75 } });
	});

	it("switches from the default to an own limit, starting from the default", async () => {
		const wrapper = await openDialog(person(null));
		await wrapper.get('[data-pick="custom"]').trigger("click");
		expect((amount(wrapper).element as HTMLInputElement).value).toBe("50");
	});

	it("toasts a refusal and stays open", async () => {
		mocks.put.mockRejectedValueOnce(new Error("Not allowed."));
		const wrapper = await openDialog(person(10));
		await save(wrapper).trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("Not allowed.");
		expect(wrapper.emitted("saved")).toBeUndefined();
		expect(save(wrapper).attributes("data-loading")).toBe("false");
	});

	it("does nothing without a person, and closes on Cancel", async () => {
		const wrapper = await openDialog(null);
		expect(wrapper.get("section").attributes("data-title")).toBe("Daily credits for ");
		await save(wrapper).trigger("click");
		expect(mocks.put).not.toHaveBeenCalled();
		await wrapper.get('[data-button="Cancel"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = await openDialog(person(null));
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
