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
			setup:
				(props, { slots }) =>
				() =>
					h("button", { type: props.type, disabled: props.disabled }, props.label ?? slots.default?.()),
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
	requires: [],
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
	it("groups tools by category in the server's order, with switches and dimmed off state", async () => {
		mocks.list.mockResolvedValue({ tools: [SEARCH, { ...EMAIL, enabled: false }] });
		const { wrapper, toggle } = await mountTools();
		expect(wrapper.findAll("[data-tool]").map((row) => row.attributes("data-tool"))).toEqual(["web_search", "send_email"]);
		expect(wrapper.findAll("section h2").map((heading) => heading.text())).toEqual(["Web", "Communication"]);
		expect(wrapper.get('[data-tool="send_email"]').text()).toContain("What Send email does.");
		expect(toggle("Web search").attributes("aria-checked")).toBe("true");
		expect(toggle("Send email").attributes("aria-checked")).toBe("false");
		expect(wrapper.get('[data-tool="send_email"] h3').classes()).toContain("text-ink-gray-7");
	});

	it("names the exact reason a dependent tool is paused", async () => {
		const OFFER = toolOf("offer_web_search", "Offer a web search", { requires: ["web_search"] });
		mocks.list.mockResolvedValue({ tools: [{ ...SEARCH, enabled: false }, OFFER] });
		const first = await mountTools();
		expect(first.wrapper.get('[data-tool="offer_web_search"] [data-slot="tool-paused"]').text()).toBe("Paused while the Web search tool is off.");

		mocks.list.mockResolvedValue({ tools: [{ ...SEARCH, configValid: false }, OFFER] });
		const second = await mountTools();
		expect(second.wrapper.get('[data-tool="offer_web_search"] [data-slot="tool-paused"]').text()).toBe("Paused until the Web search tool settings are reset.");

		mocks.list.mockResolvedValue({ tools: [{ ...SEARCH, prerequisite: { met: false, reason: "Missing key." } }, OFFER] });
		const third = await mountTools();
		expect(third.wrapper.get('[data-tool="offer_web_search"] [data-slot="tool-paused"]').text()).toBe("Paused until the Web search tool is set up.");
	});

	it("saves a switch at once without disabling it, and shows the new value meanwhile", async () => {
		let answer: (tool: AdminTool) => void = () => {};
		mocks.put.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { toggle } = await mountTools();
		await toggle("Web search").trigger("click");
		expect(toggle("Web search").attributes()).toMatchObject({ "aria-checked": "false", "aria-busy": "true" });
		expect(toggle("Web search").attributes("disabled")).toBeUndefined();
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "web_search" }, json: { enabled: false } });
		mocks.list.mockResolvedValue({ tools: [{ ...SEARCH, enabled: false }, EMAIL] });
		answer({ ...SEARCH, enabled: false });
		await flushPromises();
		expect(toggle("Web search").attributes("aria-checked")).toBe("false");
		expect(mocks.toast.success).toHaveBeenCalledWith("Web search is off");
	});

	it("puts the switch back and shows an inline hint when the change is not saved", async () => {
		mocks.put.mockRejectedValue(new Error("The server is down."));
		const { wrapper, toggle } = await mountTools();
		await toggle("Web search").trigger("click");
		await flushPromises();
		expect(toggle("Web search").attributes("aria-checked")).toBe("true");
		expect(wrapper.get('[data-tool="web_search"] [data-slot="row-save-error"]').text()).toBe("Could not save. Try again.");
		expect(mocks.toast.error).not.toHaveBeenCalled();
	});

	it("shows a config save error beside the Save bar and locks Save while a toggle is in flight", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		let resolveToggle: (tool: AdminTool) => void = () => {};
		mocks.put.mockReturnValueOnce(new Promise((resolve) => (resolveToggle = resolve)));
		const { wrapper, toggle, button } = await mountTools();
		await button("Settings")!.trigger("click");
		await wrapper.get('input[aria-label="Note"]').setValue("draft");
		await toggle("Tuned").trigger("click");
		expect(button("Save")!.attributes("disabled")).toBeDefined();
		resolveToggle({ ...TUNED, enabled: false });
		await flushPromises();

		mocks.put.mockRejectedValueOnce(new Error("Write failed"));
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get('[data-slot="config-save-error"]').text()).toBe("Could not save settings. Try again.");
	});

	it("says what a tool still needs, opens those settings, and reads the tools again once they close", async () => {
		const { wrapper, button } = await mountTools();
		expect(wrapper.findAll('[data-slot="tool-prerequisite"]')).toHaveLength(1);
		expect(wrapper.get('[data-tool="send_email"]').text()).toContain("no outgoing email sender is configured.");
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

	it("opens tool settings on demand, validates inputs, and saves changed fields over the rest", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		mocks.put.mockResolvedValue(TUNED);
		const { wrapper, button } = await mountTools();
		const disclosure = button("Settings")!;
		expect(disclosure.attributes("aria-expanded")).toBe("false");
		expect(wrapper.get("#tool-fields-tuned_tool").attributes("inert")).toBeDefined();
		await disclosure.trigger("click");
		expect(disclosure.attributes("aria-expanded")).toBe("true");
		expect(wrapper.get("#tool-fields-tuned_tool").attributes("inert")).toBeUndefined();
		expect(wrapper.text()).toContain("Adds a name");
		expect(wrapper.get('select[aria-label="Scope"]').text()).toContain("Their team");
		expect(button("Save")!.attributes("disabled")).toBeDefined();

		await wrapper.get('input[aria-label="Depth"]').setValue("");
		expect(wrapper.get('[role="alert"]').text()).toBe("Enter a number.");
		expect(button("Save")!.attributes("disabled")).toBeDefined();

		await wrapper.get('input[aria-label="Depth"]').setValue("4");
		await wrapper.get('[aria-label="Sign it"]').trigger("click");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.put).toHaveBeenCalledWith({ param: { name: "tuned_tool" }, json: { config: { signed: true, depth: 4, scope: "self", note: "hi", hidden: "kept" } } });
	});

	it("keeps what was typed in a tool's settings across collapse and switch toggles, and discards it when asked", async () => {
		mocks.list.mockResolvedValue({ tools: [TUNED] });
		mocks.put.mockResolvedValue({ ...TUNED, enabled: false });
		const { wrapper, toggle, button } = await mountTools();
		const note = () => (wrapper.get('input[aria-label="Note"]').element as HTMLInputElement).value;
		await button("Settings")!.trigger("click");
		await wrapper.get('input[aria-label="Note"]').setValue("draft");
		await button("Settings")!.trigger("click");
		expect(wrapper.find('[data-slot="unsaved-dot"]').exists()).toBe(true);
		await toggle("Tuned").trigger("click");
		await flushPromises();
		await button("Settings")!.trigger("click");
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

	it("shows a human error with collapsible details and Try again, and says when there are no tools", async () => {
		mocks.list.mockRejectedValueOnce(new Error("The tools are down."));
		const { wrapper, button } = await mountTools();
		expect(wrapper.get('[role="alert"]').text()).toContain("Could not load tools");
		expect(wrapper.get("#tools-error-details").attributes("inert")).toBeDefined();
		await button("Technical details")!.trigger("click");
		expect(wrapper.get("#tools-error-details").attributes("inert")).toBeUndefined();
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
