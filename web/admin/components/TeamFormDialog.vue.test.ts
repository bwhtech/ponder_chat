// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersonFound, TeamDetail } from "../api";
import TeamFormDialog from "./TeamFormDialog.vue";

type TeamFields = { name: string; description: string };

const mocks = vi.hoisted(() => ({
	toast: { error: vi.fn((_message: string) => undefined) },
	post: vi.fn((_input: { json: TeamFields & { adminUserId: string } }) => Promise.resolve<unknown>({})),
	patch: vi.fn((_input: { param: { id: string }; json: TeamFields }) => Promise.resolve<unknown>({})),
	push: vi.fn((_path: string) => Promise.resolve()),
	/** The person PersonSearch's stand-in picks. */
	found: { value: null as unknown },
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
	const Avatar = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("b", props.label);
		},
	});
	const Button = defineComponent({
		props: { label: String, type: { type: String, default: "button" }, loading: Boolean },
		setup(props) {
			return () => h("button", { type: props.type, "data-button": props.label, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Avatar, Button, Dialog, FormControl, toast: mocks.toast };
});
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { teams: { $post: mocks.post, ":id": { $patch: mocks.patch } } },
}));
vi.mock("./PersonSearch.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { exclude: Array, placeholder: String },
			emits: ["pick"],
			setup(props, { emit }) {
				return () => h("button", { type: "button", "data-search": props.placeholder, onClick: () => emit("pick", mocks.found.value) });
			},
		}),
	};
});

const ANA: PersonFound = { id: "u/1", name: "Ana", email: "ana@example.org" } as unknown as PersonFound;
const team = (fields: Partial<TeamDetail> = {}): TeamDetail => ({ id: "t/1", name: "HR", description: "People.", ...fields }) as unknown as TeamDetail;

async function openDialog(existing: TeamDetail | null = null) {
	// Controlled, as by a parent's v-model: the test opens it with setProps.
	const wrapper = mount(TeamFormDialog, { props: { open: false, team: existing, "onUpdate:open": () => undefined } });
	await wrapper.setProps({ open: true });
	return wrapper;
}
type Wrapper = Awaited<ReturnType<typeof openDialog>>;

const input = (wrapper: Wrapper, label: string) => wrapper.get(`[data-label="${label}"] input`);

afterEach(() => {
	vi.resetAllMocks();
});

describe("TeamFormDialog", () => {
	it("asks for a name and the first team admin on Create", async () => {
		const wrapper = await openDialog();
		expect(wrapper.get("section").attributes("data-title")).toBe("New team");
		expect(wrapper.text()).toContain("They add the rest of the team.");
		await wrapper.get("form").trigger("submit");
		expect(wrapper.get('[data-label="Name"] em').text()).toBe("Give the team a name.");
		expect(wrapper.text()).toContain("Pick the person who manages the team.");
		expect(mocks.post).not.toHaveBeenCalled();

		await input(wrapper, "Name").setValue("x".repeat(81));
		expect(wrapper.get('[data-label="Name"] em').text()).toBe("At most 80 characters.");
	});

	it("creates a team with the picked admin, and opens its page", async () => {
		mocks.found.value = ANA;
		mocks.post.mockResolvedValueOnce({ team: team({ id: "t/9" }) });
		const wrapper = await openDialog();
		await wrapper.get("[data-search]").trigger("click");
		expect(wrapper.text()).toContain("ana@example.org");
		await input(wrapper, "Name").setValue("  Sales  ");
		await input(wrapper, "Description").setValue(" Deals. ");
		await wrapper.get("form").trigger("submit");
		await flushPromises();

		expect(mocks.post).toHaveBeenCalledWith({ json: { name: "Sales", description: "Deals.", adminUserId: "u/1" } });
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(mocks.push).toHaveBeenCalledWith("/teams/t%2F9");
	});

	it("changes the picked admin", async () => {
		mocks.found.value = ANA;
		const wrapper = await openDialog();
		await wrapper.get("[data-search]").trigger("click");
		await wrapper.get('[data-button="Change"]').trigger("click");
		expect(wrapper.find("[data-search]").exists()).toBe(true);
	});

	it("edits a team's name and description, and emits it", async () => {
		const edited = team({ name: "People" });
		mocks.patch.mockResolvedValueOnce({ team: edited });
		const wrapper = await openDialog(team());
		expect(wrapper.get("section").attributes("data-title")).toBe("Edit team");
		expect((input(wrapper, "Name").element as HTMLInputElement).value).toBe("HR");
		expect(wrapper.find("[data-search]").exists()).toBe(false);

		await input(wrapper, "Name").setValue("People");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.patch).toHaveBeenCalledWith({ param: { id: "t%2F1" }, json: { name: "People", description: "People." } });
		expect(wrapper.emitted("saved")).toEqual([[edited]]);
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
		expect(mocks.push).not.toHaveBeenCalled();
	});

	it("toasts a refusal and stays open", async () => {
		mocks.patch.mockRejectedValueOnce(new Error("A team with this name exists."));
		const wrapper = await openDialog(team());
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("A team with this name exists.");
		expect(wrapper.emitted("saved")).toBeUndefined();
		expect(wrapper.get('[data-button="Save"]').attributes("data-loading")).toBe("false");
	});

	it("closes on Cancel", async () => {
		const wrapper = await openDialog();
		await wrapper.get('[data-button="Cancel"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = await openDialog();
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("keeps the fields as they are when it closes, and starts again when it opens", async () => {
		const wrapper = await openDialog();
		await input(wrapper, "Name").setValue("Draft");
		await wrapper.setProps({ open: false });
		expect(wrapper.find("form").exists()).toBe(false);
		await wrapper.setProps({ open: true });
		expect((input(wrapper, "Name").element as HTMLInputElement).value).toBe("");
	});
});
