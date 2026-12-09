// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import OpenRouterKeyDialog from "./OpenRouterKeyDialog.vue";

const mocks = vi.hoisted(() => ({
	toast: { success: vi.fn((_message: string) => undefined) },
	put: vi.fn((_input: { json: { key: string } }) => Promise.resolve<unknown>({})),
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
	const Password = defineComponent({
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
		props: { label: String, type: { type: String, default: "button" }, disabled: Boolean, loading: Boolean },
		setup(props) {
			return () => h("button", { type: props.type, disabled: props.disabled, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, Dialog, Password, toast: mocks.toast };
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { settings: { "openrouter-key": { $put: mocks.put } } },
}));

const STATUS = { source: "database", unreadable: false, updatedBy: "Ana", updatedAt: "2026-12-01T10:00:00.000Z" };

async function openDialog() {
	// Controlled, as by a parent's v-model: the test opens and closes it with setProps.
	const wrapper = mount(OpenRouterKeyDialog, { props: { open: false, title: "Add the OpenRouter key", source: "none", "onUpdate:open": () => undefined } });
	await wrapper.setProps({ open: true });
	return wrapper;
}
type Wrapper = Awaited<ReturnType<typeof openDialog>>;

const submit = (wrapper: Wrapper) => wrapper.get('button[type="submit"]');

afterEach(() => {
	vi.resetAllMocks();
});

describe("OpenRouterKeyDialog", () => {
	it("can't save an empty key", async () => {
		const wrapper = await openDialog();
		expect(wrapper.get("section").attributes("data-title")).toBe("Add the OpenRouter key");
		expect(submit(wrapper).attributes("disabled")).toBeDefined();
		await wrapper.get("input").setValue("   ");
		await wrapper.get("form").trigger("submit");
		expect(mocks.put).not.toHaveBeenCalled();
	});

	it("saves the trimmed key, emits its status and closes", async () => {
		let answer: (value: unknown) => void = () => undefined;
		mocks.put.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const wrapper = await openDialog();
		await wrapper.get("input").setValue("  sk-or-v1-abc  ");
		await wrapper.get("form").trigger("submit");
		expect(submit(wrapper).text()).toBe("Checking…");
		// A second submit while OpenRouter checks the key does nothing.
		await wrapper.get("form").trigger("submit");
		answer(STATUS);
		await flushPromises();

		expect(mocks.put).toHaveBeenCalledTimes(1);
		expect(mocks.put).toHaveBeenCalledWith({ json: { key: "sk-or-v1-abc" } });
		expect(wrapper.emitted("saved")).toEqual([[STATUS]]);
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(mocks.toast.success).toHaveBeenCalledWith("OpenRouter key saved");
		expect(submit(wrapper).text()).toBe("Save key");
	});

	it("shows a refusal under the field, clears it on typing, and empties when it opens again", async () => {
		mocks.put.mockRejectedValueOnce(new Error("OpenRouter does not know this key."));
		const wrapper = await openDialog();
		await wrapper.get("input").setValue("sk-bad");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("em").text()).toBe("OpenRouter does not know this key.");
		expect(wrapper.emitted("saved")).toBeUndefined();

		await wrapper.get("input").setValue("sk-bad2");
		expect(wrapper.find("em").exists()).toBe(false);

		await wrapper.setProps({ open: false });
		await wrapper.setProps({ open: true });
		expect((wrapper.get("input").element as HTMLInputElement).value).toBe("");
	});

	it("closes on Cancel", async () => {
		const wrapper = await openDialog();
		await wrapper.get('button[type="button"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = await openDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
