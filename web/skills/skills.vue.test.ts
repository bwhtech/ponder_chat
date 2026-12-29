// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, type Slots, type VNode } from "vue";
import SkillChip from "./SkillChip.vue";
import SkillMenu from "./SkillMenu.vue";
import { skills, type SkillOption } from "./skills";
import UseSkillPart from "./UseSkillPart.vue";

/**
 * The skill chip, the $ menu and a use_skill step. frappe-ui's HoverCard shows its trigger,
 * its card and its `open` prop, with buttons that ask it to open or close; the Tool
 * components show their props. getToolPhase is frappe-ui-ai-elements' own table.
 */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	type Fn = (...args: unknown[]) => unknown;
	const isFn = (value: unknown): value is Fn => typeof value === "function";
	const call = (fn: unknown, ...args: unknown[]) => (isFn(fn) ? fn(...args) : undefined);
	return {
		HoverCard: defineComponent({
			name: "HoverCard",
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h("div", { "data-stub": "HoverCard", "data-open": String(attrs.open) }, [
						h("div", { "data-part": "trigger" }, slots.trigger?.()),
						h("div", { "data-part": "card" }, slots.default?.()),
						h("button", { type: "button", "data-hover": "in", onClick: () => call(attrs["onUpdate:open"], true) }),
						h("button", { type: "button", "data-hover": "out", onClick: () => call(attrs["onUpdate:open"], false) }),
					]);
			},
		}),
	};
});

vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h } = await import("vue");
	const allSlots = (slots: Slots): VNode[] => Object.values(slots).flatMap((slot) => (slot ? slot() : []));
	const shows = (name: string, ...props: string[]) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h(
						"div",
						{
							"data-stub": name,
							...Object.fromEntries(props.map((prop) => [`data-${prop}`, typeof attrs[prop] === "string" ? attrs[prop] : JSON.stringify(attrs[prop] ?? null)])),
						},
						allSlots(slots),
					);
			},
		});
	type State = ToolMessagePart["state"];
	return {
		Tool: shows("Tool"),
		ToolContent: shows("ToolContent"),
		ToolHeader: shows("ToolHeader", "title", "icon", "tool-name"),
		ToolOutput: shows("ToolOutput", "error-text"),
		getToolName: (part: ToolMessagePart) => (part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length)),
		getToolPhase: (state: State, context: { streaming?: boolean; approved?: boolean } = {}) => {
			const streaming = context.streaming ?? true;
			const phases: Record<State, string> = {
				"input-streaming": streaming ? "preparing" : "stopped",
				"input-available": streaming ? "running" : "stopped",
				"approval-requested": "needs-approval",
				"approval-responded": context.approved === false ? "denied" : streaming ? "running" : "approved",
				"output-available": "done",
				"output-error": "failed",
				"output-denied": "denied",
			};
			return phases[state];
		},
	};
});

type Wrapper = VueWrapper | ReturnType<VueWrapper["find"]>;

const SKILLS: SkillOption[] = [
	{ name: "release-notes", description: "Writes release notes from a list of changes." },
	{ name: "tone", description: "Rewrites text in a kinder tone." },
];

beforeEach(() => {
	skills.value = SKILLS;
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("SkillChip", () => {
	it("shows the skill's title, and its card only when it has a description", async () => {
		const wrapper = mount(SkillChip, { props: { name: "release-notes" } });
		expect(wrapper.find('[data-slot="skill-chip"]').text()).toBe("Release notes");
		expect(wrapper.find('[data-slot="skill-chip"]').classes()).toContain("pr-2.5");
		expect(wrapper.find("button[aria-label]").exists()).toBe(false);
		expect(wrapper.find('[data-slot="skill-card"]').text()).toContain("$release-notes");
		expect(wrapper.find('[data-slot="skill-card"]').text()).toContain("Writes release notes from a list of changes.");

		expect(wrapper.find('[data-stub="HoverCard"]').attributes("data-open")).toBe("false");
		await wrapper.find('[data-hover="in"]').trigger("click");
		expect(wrapper.find('[data-stub="HoverCard"]').attributes("data-open")).toBe("true");
		await wrapper.find('[data-hover="out"]').trigger("click");
		expect(wrapper.find('[data-stub="HoverCard"]').attributes("data-open")).toBe("false");

		const unknown = mount(SkillChip, { props: { name: "gone" } });
		await unknown.find('[data-hover="in"]').trigger("click");
		expect(unknown.find('[data-stub="HoverCard"]').attributes("data-open")).toBe("false");
	});

	it("can be removed from the message box", async () => {
		const wrapper = mount(SkillChip, { props: { name: "tone", removable: true } });
		expect(wrapper.find('[data-slot="skill-chip"]').classes()).toContain("pr-1");
		await wrapper.find('button[aria-label="Remove Tone"]').trigger("click");
		expect(wrapper.emitted("remove")).toEqual([[]]);
	});
});

describe("SkillMenu", () => {
	const scrolled = vi.fn();
	beforeEach(() => {
		scrolled.mockClear();
		Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrolled, configurable: true, writable: true });
	});

	it("lists the skills, marks the active one, and chooses on press", async () => {
		const wrapper = mount(SkillMenu, { props: { items: SKILLS, query: "", active: 0 }, attachTo: document.body });
		const options = wrapper.findAll('[role="option"]');
		expect(options.map((option) => option.text())).toEqual(["Release notesWrites release notes from a list of changes.", "ToneRewrites text in a kinder tone."]);
		expect(options[0]?.attributes("aria-selected")).toBe("true");
		expect(options[0]?.classes()).toContain("bg-surface-gray-3");
		expect(options[1]?.attributes("id")).toBe("skill-option-tone");
		expect(wrapper.text()).not.toContain("matching");

		await options[1]?.trigger("mouseenter");
		expect(wrapper.emitted("hover")).toEqual([[1]]);
		await options[1]?.trigger("mousedown");
		expect(wrapper.emitted("choose")).toEqual([[SKILLS[1]]]);

		await wrapper.setProps({ active: 1 });
		await nextTick();
		await flushPromises();
		expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
		expect(scrolled.mock.contexts[0]).toBe(options[1]?.element);
		expect(wrapper.get('[data-slot="skill-menu"]').classes()).toContain("bottom-full");
		await wrapper.setProps({ placement: "below" });
		expect(wrapper.get('[data-slot="skill-menu"]').classes()).toContain("top-full");
		wrapper.unmount();
	});

	it("says when no skill matches", async () => {
		const wrapper = mount(SkillMenu, { props: { items: [], query: "xyz", active: 0 } });
		expect(wrapper.text()).toContain("matching “xyz”");
		expect(wrapper.text()).toContain("No skill matches “xyz”.");
		expect(wrapper.find('[role="listbox"]').exists()).toBe(false);
		// No list to scroll.
		await wrapper.setProps({ active: 2 });
		await flushPromises();
		expect(scrolled).not.toHaveBeenCalled();
	});
});

describe("UseSkillPart", () => {
	const part = (state: "input-streaming" | "input-available" | "output-available", input: unknown): ToolMessagePart =>
		state === "output-available"
			? { type: "tool-use_skill", toolCallId: "c1", state, input, output: {} }
			: state === "input-available"
				? { type: "tool-use_skill", toolCallId: "c1", state, input }
				: { type: "tool-use_skill", toolCallId: "c1", state, input };
	const title = (wrapper: Wrapper) => wrapper.find('[data-stub="ToolHeader"]').attributes("data-title");

	it("says it is loading the skill, then that it picked it, with what the skill is for", () => {
		expect(title(mount(UseSkillPart, { props: { part: part("input-streaming", { name: "tone" }), streaming: true } }))).toBe("Loading skill “Tone”");
		expect(title(mount(UseSkillPart, { props: { part: part("input-available", { name: "tone" }), streaming: true } }))).toBe("Loading skill “Tone”");
		const done = mount(UseSkillPart, { props: { part: part("output-available", { name: "tone" }), streaming: false } });
		expect(title(done)).toBe("Picked skill “Tone”");
		expect(done.find('[data-stub="ToolHeader"]').attributes("data-icon")).toBe("lucide-sparkles");
		expect(done.find('[data-stub="ToolHeader"]').attributes("data-tool-name")).toBe("use_skill");
		expect(done.find("p").text()).toBe("Ponder chose this skill for the question. Rewrites text in a kinder tone.");
		expect(done.find('[data-stub="ToolOutput"]').exists()).toBe(false);
	});

	it("says it could not load the skill when the call failed or stopped", () => {
		const failed: ToolMessagePart = { type: "tool-use_skill", toolCallId: "c1", state: "output-error", input: { name: "release-notes" }, errorText: "No such skill" };
		const wrapper = mount(UseSkillPart, { props: { part: failed } });
		expect(title(wrapper)).toBe("Could not load skill “Release notes”");
		expect(wrapper.find('[data-stub="ToolOutput"]').attributes("data-error-text")).toBe("No such skill");

		const stopped = mount(UseSkillPart, { props: { part: part("input-available", { name: "tone" }), streaming: false } });
		expect(title(stopped)).toBe("Could not load skill “Tone”");
	});

	it("names no skill before its name streams in", () => {
		const wrapper = mount(UseSkillPart, { props: { part: part("input-streaming", undefined), streaming: true } });
		expect(title(wrapper)).toBe("Loading skill a skill");
		expect(wrapper.find("p").text()).toBe("Ponder chose this skill for the question.");
		const unknown = mount(UseSkillPart, { props: { part: part("output-available", { name: "gone" }) } });
		expect(title(unknown)).toBe("Picked skill “Gone”");
		expect(unknown.find("p").text()).toBe("Ponder chose this skill for the question.");
	});
});
