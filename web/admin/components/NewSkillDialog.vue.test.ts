// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillDetail } from "../api";
import NewSkillDialog from "./NewSkillDialog.vue";

type SkillPost = { json: { name: string; description: string; automatic: boolean; body: string; enabled: boolean } };

const mocks = vi.hoisted(() => ({
	toast: { error: vi.fn((_message: string) => undefined) },
	post: vi.fn((_input: SkillPost) => Promise.resolve<unknown>({ id: "s1" })),
	push: vi.fn((_path: string) => Promise.resolve()),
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
	const Button = defineComponent({
		props: { label: String, type: { type: String, default: "button" }, loading: Boolean },
		setup(props) {
			return () => h("button", { type: props.type, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, Dialog, FormControl, toast: mocks.toast };
});
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { skills: { $post: mocks.post } },
}));

const SOURCE = { id: "s0", name: "meeting-notes", description: "Notes from a meeting.", automatic: false, body: "Write the decisions." } as const;
const source = (): SkillDetail => ({ ...SOURCE }) as unknown as SkillDetail;

async function openDialog(from: SkillDetail | null = null) {
	const wrapper = mount(NewSkillDialog, { props: { open: false, from } });
	await wrapper.setProps({ open: true });
	return wrapper;
}

const field = (wrapper: Awaited<ReturnType<typeof openDialog>>, label: string) => wrapper.get(`[data-label="${label}"]`);
const valueOf = (wrapper: Awaited<ReturnType<typeof openDialog>>, label: string) => (field(wrapper, label).get("input").element as HTMLInputElement).value;

afterEach(() => {
	vi.resetAllMocks();
});

describe("NewSkillDialog", () => {
	it("opens empty, keeps a typed name as a skill name, and shows no errors before Create", async () => {
		const wrapper = await openDialog();
		expect(wrapper.get("section").attributes("data-title")).toBe("New skill");
		expect(valueOf(wrapper, "Name")).toBe("");
		expect(field(wrapper, "Name").text()).toContain("People type $name to use it.");

		await field(wrapper, "Name").get("input").setValue("Meeting Notes!");
		expect(valueOf(wrapper, "Name")).toBe("meeting-notes");
		expect(field(wrapper, "Name").text()).toContain("People type $meeting-notes to use it.");
		await field(wrapper, "Description").get("input").setValue("Short");
		expect(field(wrapper, "Description").text()).toContain("5 of 300 characters.");
		expect(wrapper.findAll("em")).toHaveLength(0);
	});

	it("shows what is missing on Create, and does not post", async () => {
		const wrapper = await openDialog();
		await wrapper.get("form").trigger("submit");
		expect(field(wrapper, "Name").get("em").text()).toBe("Add a name.");
		expect(field(wrapper, "Description").get("em").text()).toContain("Add a description.");
		expect(mocks.post).not.toHaveBeenCalled();
	});

	it("creates a new skill, off and automatic, without trailing hyphens, and opens it", async () => {
		mocks.post.mockResolvedValueOnce({ id: "s9" });
		const wrapper = await openDialog();
		await field(wrapper, "Name").get("input").setValue("notes-");
		await field(wrapper, "Description").get("input").setValue("Takes notes.");
		await wrapper.get("form").trigger("submit");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { name: "notes", description: "Takes notes.", automatic: true, body: "", enabled: false } });
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(mocks.push).toHaveBeenCalledWith("/skills/s9");
	});

	it("duplicates a skill with its description, instructions and kind", async () => {
		const wrapper = await openDialog(source());
		expect(wrapper.get("section").attributes("data-title")).toBe("Duplicate skill");
		expect(valueOf(wrapper, "Name")).toBe("meeting-notes-copy");
		expect(valueOf(wrapper, "Description")).toBe("Notes from a meeting.");
		expect(wrapper.get('button[type="submit"]').text()).toBe("Duplicate");

		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.post).toHaveBeenCalledWith({
			json: { name: "meeting-notes-copy", description: "Notes from a meeting.", automatic: false, body: "Write the decisions.", enabled: false },
		});
	});

	it("toasts a refusal and stays open", async () => {
		mocks.post.mockRejectedValueOnce(new Error("A skill with this name exists."));
		const wrapper = await openDialog(source());
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("A skill with this name exists.");
		expect(mocks.push).not.toHaveBeenCalled();
		expect(wrapper.get('button[type="submit"]').attributes("data-loading")).toBe("false");
	});

	it("closes on Cancel, and starts again when it opens", async () => {
		const wrapper = await openDialog();
		await field(wrapper, "Name").get("input").setValue("draft");
		await wrapper.get("form").trigger("submit");
		await wrapper.get('button[type="button"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);

		await wrapper.setProps({ open: false });
		await wrapper.setProps({ open: true });
		expect(valueOf(wrapper, "Name")).toBe("");
		expect(wrapper.findAll("em")).toHaveLength(0);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = await openDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
