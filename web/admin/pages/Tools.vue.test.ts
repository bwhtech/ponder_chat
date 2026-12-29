// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminTool } from "../api";
import { isMobile } from "../lib/viewport";
import { settingsOpen, settingsTab } from "../store";
import Tools from "./Tools.vue";

type Put = { param: { name: string }; json: { enabled?: boolean; config?: Record<string, unknown> } };

const mocks = vi.hoisted(() => ({
	list: vi.fn<() => Promise<{ tools: AdminTool[] }>>(),
	put: vi.fn<(arg: Put) => Promise<AdminTool>>(),
	push: vi.fn<(to: unknown) => Promise<void>>(),
	toast: { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() },
}));

/** Light stand-ins for frappe-ui: native controls that pass v-model on. */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const box = (tag: string) =>
		defineComponent({
			props: { title: String, label: String },
			setup:
				(props, { slots }) =>
				() =>
					h(tag, [props.title, props.label, slots.description?.(), slots.default?.()]),
		});
	const field = (tag: "input" | "select") =>
		defineComponent({
			props: { modelValue: String, disabled: Boolean, options: { type: Array<{ value: string; label: string }>, default: () => [] } },
			emits: ["update:modelValue"],
			setup:
				(props, { emit }) =>
				() =>
					h(
						tag,
						{ value: props.modelValue, disabled: props.disabled, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) },
						props.options.map((option) => h("option", { value: option.value }, option.label)),
					),
		});
	return {
		Badge: box("span"),
		Button: defineComponent({
			props: { label: String, disabled: Boolean, type: { type: String as () => "button" | "submit", default: "button" } },
			setup: (props) => () => h("button", { type: props.type, disabled: props.disabled }, props.label),
		}),
		PageHeader: box("header"),
		PageHeaderMobile: box("header"),
		Select: field("select"),
		SettingsRow: box("div"),
		Skeleton: box("i"),
		Switch: defineComponent({
			props: { modelValue: Boolean, disabled: Boolean },
			emits: ["update:modelValue"],
			setup:
				(props, { emit }) =>
				() =>
					h("button", {
						type: "button",
						role: "switch",
						"aria-checked": String(props.modelValue),
						disabled: props.disabled,
						onClick: () => emit("update:modelValue", !props.modelValue),
					}),
		}),
		TextInput: field("input"),
		toast: mocks.toast,
	};
});
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../store", async () => {
	const { ref } = await import("vue");
	return { settingsOpen: ref(false), settingsTab: ref("general") };
});
vi.mock("../components/AccountMenu.vue", () => ({ default: { render: () => null } }));
vi.mock("../api", () => ({
	admin: { tools: { $get: () => mocks.list(), ":name": { $put: (arg: Put) => mocks.put(arg) } } },
	unwrap: <T>(call: Promise<T>) => call,
}));

const toolOf = (name: string, label: string, changes: Partial<AdminTool> = {}): AdminTool => ({
	name,
	packId: null,
	label,
	summary: `What ${label} does.`,
	category: "web",
	enabled: true,
	defaultEnabled: true,
	source: "default",
	config: {},
	configValid: true,
	fields: [],
	settingsLink: null,
	prerequisite: { met: true },
	updatedBy: null,
	updatedAt: null,
	...changes,
});
const SEARCH = toolOf("web_search", "Web search");
const EMAIL = toolOf("send_email", "Send email", {
	category: "communication",
	prerequisite: { met: false, reason: "No outgoing email sender is configured." },
	settingsLink: { tab: "email", label: "Email settings" },
});
const TUNED = toolOf("tuned_tool", "Tuned", {
	config: { signed: false, depth: 2, scope: "self", note: "hi", hidden: "kept" },
	fields: [
		{ key: "signed", label: "Sign it", description: "Adds a name", kind: "boolean" },
		{ key: "depth", label: "Depth", kind: "number" },
		{
			key: "scope",
			label: "Scope",
			kind: "select",
			options: [
				{ value: "self", label: "Only them" },
				{ value: "team", label: "Their team" },
			],
		},
		{ key: "note", label: "Note", kind: "string" },
	],
});

const unmounts: (() => void)[] = [];
async function mountTools() {
	const wrapper = mount(Tools);
	unmounts.push(() => wrapper.unmount());
	await flushPromises();
	const toggle = (label: string) => wrapper.get(`[role="switch"][aria-label="${label} on for everyone"]`);
	const button = (label: string) => wrapper.findAll("button").find((each) => each.text() === label);
	return { wrapper, toggle, button };
}

beforeEach(() => {
	mocks.list.mockResolvedValue({ tools: [SEARCH, EMAIL] });
});
afterEach(() => {
	for (const unmount of unmounts.splice(0)) unmount();
	settingsOpen.value = false;
	settingsTab.value = "general";
	isMobile.value = false;
	vi.resetAllMocks();
});

describe("Tools", () => {
	it("lists every tool in the server's order, with its category and switch", async () => {
		mocks.list.mockResolvedValue({ tools: [SEARCH, { ...EMAIL, enabled: false }] });
		const { wrapper, toggle } = await mountTools();
		expect(wrapper.findAll("[data-tool]").map((row) => row.attributes("data-tool"))).toEqual(["web_search", "send_email"]);
		expect(wrapper.get('[data-tool="send_email"]').text()).toContain("What Send email does.");
		expect(wrapper.get('[data-tool="send_email"]').text()).toContain("Communication");
		expect(toggle("Web search").attributes("aria-checked")).toBe("true");
		expect(toggle("Send email").attributes("aria-checked")).toBe("false");
	});

	it("saves a switch at once, and shows the new value meanwhile", async () => {
		let answer: (tool: AdminTool) => void = () => {};
		mocks.put.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { toggle } = await mountTools();
		await toggle("Web search").trigger("click");
		expect(toggle("Web search").attributes()).toMatchObject({ "aria-checked": "false", disabled: "" });
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "web_search" }, json: { enabled: false } });
		mocks.list.mockResolvedValue({ tools: [{ ...SEARCH, enabled: false }, EMAIL] });
		answer({ ...SEARCH, enabled: false });
		await flushPromises();
		expect(toggle("Web search").attributes("aria-checked")).toBe("false");
		expect(mocks.toast.success).toHaveBeenCalledWith("Web search is off");
	});

	it("puts the switch back when the change is not saved", async () => {
		mocks.put.mockRejectedValue(new Error("The server is down."));
		const { toggle } = await mountTools();
		await toggle("Web search").trigger("click");
		await flushPromises();
		expect(toggle("Web search").attributes("aria-checked")).toBe("true");
		expect(mocks.toast.error).toHaveBeenCalledWith("The server is down.");
	});

	it("says what a tool still needs, opens those settings, and reads the tools again once they close", async () => {
		const { wrapper, button } = await mountTools();
		expect(wrapper.findAll('[data-slot="tool-prerequisite"]')).toHaveLength(1);
		expect(wrapper.get('[data-tool="send_email"]').text()).toContain("No outgoing email sender is configured.");
		await button("Email settings")!.trigger("click");
		expect([settingsOpen.value, settingsTab.value]).toEqual([true, "email"]);

		mocks.list.mockResolvedValue({ tools: [SEARCH, { ...EMAIL, prerequisite: { met: true } }] });
		settingsOpen.value = false;
		await flushPromises();
		expect(wrapper.find('[data-slot="tool-prerequisite"]').exists()).toBe(false);
	});

	it("goes to the Settings page's section on a phone", async () => {
		isMobile.value = true;
		const { button } = await mountTools();
		await button("Email settings")!.trigger("click");
		expect(mocks.push).toHaveBeenCalledWith({ path: "/settings", hash: "#email" });
		expect(settingsOpen.value).toBe(false);
	});

	it("draws the settings a tool declares, and saves the changed ones over the rest", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		mocks.put.mockResolvedValue(TUNED);
		const { wrapper, button } = await mountTools();
		expect(wrapper.text()).toContain("Adds a name");
		expect(wrapper.get('select[aria-label="Scope"]').text()).toContain("Their team");
		expect(button("Save")).toBeUndefined();

		await wrapper.get('input[aria-label="Depth"]').setValue("");
		expect(wrapper.get('[role="alert"]').text()).toBe("Enter a number.");
		expect(button("Save")!.attributes("disabled")).toBeDefined();

		await wrapper.get('input[aria-label="Depth"]').setValue("4");
		await wrapper.get('[aria-label="Sign it"]').trigger("click");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "tuned_tool" }, json: { config: { signed: true, depth: 4, scope: "self", note: "hi", hidden: "kept" } } });
	});

	it("keeps what was typed in a tool's settings when its switch changes, and discards it when asked", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		mocks.put.mockResolvedValue({ ...TUNED, enabled: false });
		const { wrapper, toggle, button } = await mountTools();
		const note = () => (wrapper.get('input[aria-label="Note"]').element as HTMLInputElement).value;
		await wrapper.get('input[aria-label="Note"]').setValue("draft");
		await toggle("Tuned").trigger("click");
		await flushPromises();
		expect(note()).toBe("draft");
		await button("Discard")!.trigger("click");
		expect(note()).toBe("hi");
	});

	it("shows the settings that another admin saved meanwhile, and saves a choice over them", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		const { wrapper } = await mountTools();
		await wrapper.get('input[aria-label="Note"]').setValue("draft");

		mocks.list.mockResolvedValue({ tools: [{ ...TUNED, config: { ...TUNED.config, note: "theirs" } }] });
		settingsOpen.value = true;
		await flushPromises();
		settingsOpen.value = false;
		await flushPromises();
		expect((wrapper.get('input[aria-label="Note"]').element as HTMLInputElement).value).toBe("theirs");

		mocks.put.mockResolvedValue(TUNED);
		await wrapper.get('select[aria-label="Scope"]').setValue("team");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "tuned_tool" }, json: { config: { ...TUNED.config, note: "theirs", scope: "team" } } });
	});

	it("says when a tool's saved settings are not valid, and resets them", async () => {
		mocks.list.mockResolvedValue({ tools: [{ ...EMAIL, configValid: false }] });
		mocks.put.mockResolvedValue(EMAIL);
		const { wrapper, button } = await mountTools();
		expect(wrapper.get('[data-slot="tool-invalid"]').text()).toContain("saved settings are not valid");
		expect(button("Email settings")).toBeUndefined();
		await button("Reset settings")!.trigger("click");
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "send_email" }, json: { config: {} } });
	});

	it("shows a failed load with Try again, and says when there are no tools", async () => {
		mocks.list.mockRejectedValueOnce(new Error("The tools are down."));
		const { wrapper, button } = await mountTools();
		expect(wrapper.get('[role="alert"]').text()).toContain("The tools are down.");
		let answer: (data: { tools: AdminTool[] }) => void = () => {};
		mocks.list.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await button("Try again")!.trigger("click");
		expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true);
		answer({ tools: [] });
		await flushPromises();
		expect(wrapper.text()).toContain("No tools");
	});
});
