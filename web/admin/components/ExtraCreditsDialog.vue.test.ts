// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import ExtraCreditsDialog from "./ExtraCreditsDialog.vue";

const mocks = vi.hoisted(() => ({
	toast: { error: vi.fn((_message: string) => undefined) },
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
		props: { modelValue: { type: String, default: "" }, label: String, error: String },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("label", { "data-label": props.label }, [
					h("input", { value: props.modelValue, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) }),
					props.error ? h("em", props.error) : null,
				]);
		},
	});
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label, "data-disabled": String(props.disabled), "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, Dialog, FormControl, toast: mocks.toast };
});

async function openDialog(suggested: number, submit: (credits: number) => Promise<void>) {
	const wrapper = mount(ExtraCreditsDialog, { props: { open: false, title: "Approve Ana's request", confirmLabel: "Approve", suggested, submit } });
	await wrapper.setProps({ open: true });
	return wrapper;
}
type Wrapper = Awaited<ReturnType<typeof openDialog>>;

const amount = (wrapper: Wrapper) => wrapper.get("input");
const confirm = (wrapper: Wrapper) => wrapper.get('[data-button="Approve"]');

afterEach(() => {
	vi.resetAllMocks();
});

describe("ExtraCreditsDialog", () => {
	it("suggests the amount asked for, and at least 1", async () => {
		const submit = vi.fn((_credits: number) => Promise.resolve());
		expect((amount(await openDialog(40, submit)).element as HTMLInputElement).value).toBe("40");
		const wrapper = await openDialog(0, submit);
		expect((amount(wrapper).element as HTMLInputElement).value).toBe("1");
		expect(wrapper.get("section").attributes("data-title")).toBe("Approve Ana's request");
	});

	it("submits the amount and closes", async () => {
		const submit = vi.fn((_credits: number) => Promise.resolve());
		const wrapper = await openDialog(40, submit);
		await amount(wrapper).setValue("25");
		await confirm(wrapper).trigger("click");
		await flushPromises();
		expect(submit).toHaveBeenCalledWith(25);
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("needs a whole number above 0", async () => {
		const submit = vi.fn((_credits: number) => Promise.resolve());
		const wrapper = await openDialog(40, submit);
		for (const value of ["0", "2.5", ""]) {
			await amount(wrapper).setValue(value);
			expect(wrapper.get("em").text()).toBe("Enter a whole number above 0.");
			expect(confirm(wrapper).attributes("data-disabled")).toBe("true");
		}
		await confirm(wrapper).trigger("click");
		expect(submit).not.toHaveBeenCalled();
	});

	it("toasts a failed call and stays open", async () => {
		const submit = vi.fn((_credits: number) => Promise.reject(new Error("The request was already decided.")));
		const wrapper = await openDialog(40, submit);
		await confirm(wrapper).trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("The request was already decided.");
		expect(wrapper.emitted("update:open")).toBeUndefined();
		expect(confirm(wrapper).attributes("data-loading")).toBe("false");
	});

	it("closes on Cancel", async () => {
		const wrapper = await openDialog(40, () => Promise.resolve());
		await wrapper.get('[data-button="Cancel"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = await openDialog(40, () => Promise.resolve());
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
