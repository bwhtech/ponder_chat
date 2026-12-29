// @vitest-environment happy-dom
/** The shared approval card, bound to a spec by the registry. */
import { mount } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computed, defineComponent } from "vue";
import { CHAT_FILES_KEY } from "../email/approval";
import ApprovalCardShell from "./ApprovalCardShell.vue";
import { drawWith } from "./drawings";
import { createWebToolRegistry, type ApprovalCardSpec } from "./registry";
import * as renderers from "./renderers";

/** The library's components, plain: a Button is a <button>, and the others show their text and slots. */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return { Button: defineComponent({ name: "Button", props: { label: String }, setup: (props) => () => h("button", { type: "button" }, props.label) }) };
});
vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h } = await import("vue");
	const box = (name: string) =>
		defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					h("div", slots.default?.()),
		});
	const text = (name: string, prop: string) =>
		defineComponent({
			name,
			props: [prop],
			setup:
				(props: Record<string, string>, { slots }) =>
				() =>
					h("div", [props[prop], slots.description?.()]),
		});
	return {
		getToolName: (part: ToolMessagePart) => (part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length)),
		Confirmation: box("Confirmation"),
		ConfirmationActions: box("ConfirmationActions"),
		ConfirmationTitle: text("ConfirmationTitle", "title"),
		ConfirmationAction: defineComponent({ name: "ConfirmationAction", props: { label: String }, setup: (props) => () => h("button", { type: "button" }, props.label) }),
		MessageResponse: text("MessageResponse", "content"),
		Tool: box("Tool"),
		ToolContent: box("ToolContent"),
		ToolHeader: text("ToolHeader", "title"),
		ToolOutput: text("ToolOutput", "errorText"),
	};
});

const undo = vi.fn<(id: unknown) => void>();
const spec: ApprovalCardSpec = {
	icon: "lucide-flag",
	question: (input) => `Raise “${String(input.name)}”?`,
	settledTitle: (part) => (part.state === "output-available" ? "Raised it" : "Did not raise it"),
	subtitle: (_input, { chatFiles }) => `With ${chatFiles?.get("f1")?.name ?? "no file"}`,
	meta: (input) => (input.loud ? ["Loud", "Bright"] : []),
	blockedReason: (input) => (input.late ? "Too late for that." : undefined),
	details: (input) => (typeof input.note === "string" ? { showLabel: "Show note", hideLabel: "Hide note", markdown: input.note } : undefined),
	settledDetail: (part, { chatFiles }) => (part.state === "output-available" ? `On ${chatFiles?.get("f1")?.name}` : undefined),
	settledFailure: (part) => (part.state === "output-available" && part.output === "gone" ? "It went away." : undefined),
	resultAction: ({ id }) => (id ? { label: "Lower it", onClick: () => undo(id) } : undefined),
};

const asking = (input: Record<string, unknown>): ToolMessagePart => ({ type: "tool-raise", toolCallId: "c1", state: "approval-requested", input, approval: { id: "ap1" } });
const done = (output: unknown): ToolMessagePart => ({ type: "tool-raise", toolCallId: "c1", state: "output-available", input: { name: "flag" }, output });

function draw(part: ToolMessagePart, use: ApprovalCardSpec = spec) {
	const registry = createWebToolRegistry();
	registry.register({ name: "raise", display: "standing", approvalCard: use });
	const onApprove = vi.fn<() => void>();
	const onDeny = vi.fn<() => void>();
	const wrapper = mount(registry.get("raise")!.renderer!, {
		props: { part, streaming: false, onApprove, onDeny },
		global: { provide: { [CHAT_FILES_KEY as symbol]: computed(() => new Map([["f1", { name: "Map.pdf" }]])) } },
	});
	const button = (text: string) => wrapper.findAll("button").find((each) => each.text() === text);
	return { wrapper, button, onApprove, onDeny };
}

beforeEach(() => {
	drawWith(renderers);
	undo.mockReset();
});

describe("a tool with an approvalCard", () => {
	it("is drawn by the shared card, which asks for approval itself", () => {
		const registry = createWebToolRegistry();
		registry.register({ name: "raise", display: "standing", approvalCard: spec });
		expect(registry.get("raise")?.customApproval).toBe(true);
		expect(
			draw(asking({ name: "flag" }))
				.wrapper.findComponent(ApprovalCardShell)
				.exists(),
		).toBe(true);
	});

	it("keeps a renderer of its own", () => {
		const registry = createWebToolRegistry();
		const own = defineComponent({ render: () => null });
		registry.register({ name: "raise", display: "standing", approvalCard: spec, renderer: own });
		expect(registry.get("raise")?.renderer).toBe(own);
		expect(registry.get("raise")?.customApproval).toBeUndefined();
	});
});

describe("ApprovalCardShell, while it waits for the person", () => {
	it("asks, shows what is approved, and answers", async () => {
		const { wrapper, button, onApprove, onDeny } = draw(asking({ name: "flag", loud: true }));
		expect(wrapper.text()).toContain("Raise “flag”?");
		expect(wrapper.get('[data-slot="approval-subtitle"]').text()).toBe("With Map.pdf");
		expect(wrapper.get('[data-slot="approval-meta"]').text()).toContain("Loud · Bright");
		expect(wrapper.find("button[aria-expanded]").exists()).toBe(false);

		await button("Deny")!.trigger("click");
		expect(onDeny).toHaveBeenCalledOnce();
		expect(onApprove).not.toHaveBeenCalled();
		await button("Approve")!.trigger("click");
		expect(onApprove).toHaveBeenCalledOnce();
	});

	it("opens and closes the details", async () => {
		const { wrapper, button } = draw(asking({ name: "flag", note: "Mind the **wind**." }));
		const toggle = button("Show note")!;
		expect(toggle.attributes("aria-expanded")).toBe("false");
		await toggle.trigger("click");
		expect(toggle.attributes("aria-expanded")).toBe("true");
		expect(toggle.text()).toBe("Hide note");
		expect(wrapper.find('[data-slot="approval-details"]').exists()).toBe(true);
		await toggle.trigger("click");
		expect(wrapper.find('[data-slot="approval-details"]').exists()).toBe(false);
	});

	it("says why it is blocked, and can only be denied", async () => {
		const { wrapper, button, onApprove, onDeny } = draw(asking({ name: "flag", loud: true, late: true }));
		expect(wrapper.get('[data-slot="approval-subtitle"]').text()).toBe("Too late for that.");
		expect(wrapper.find('[data-slot="approval-meta"]').exists()).toBe(false);
		expect(button("Approve")!.attributes("disabled")).toBeDefined();
		await button("Approve")!.trigger("click");
		expect(onApprove).not.toHaveBeenCalled();
		await button("Deny")!.trigger("click");
		expect(onDeny).toHaveBeenCalledOnce();
	});

	it("names its parts as the spec says", async () => {
		const { wrapper } = draw(asking({ name: "flag", loud: true, note: "Hi" }), { ...spec, slots: { subtitle: "flag-file", meta: "flag-look", details: "flag-note" } });
		await wrapper.get("button[aria-expanded]").trigger("click");
		for (const slot of ["flag-file", "flag-look", "flag-note"]) expect(wrapper.find(`[data-slot="${slot}"]`).exists()).toBe(true);
	});
});

describe("ApprovalCardShell, after the person answered", () => {
	it("is a line with its detail and the action on what it made", async () => {
		const { wrapper, button } = draw(done({ id: "flag-1" }));
		expect(wrapper.find('[data-slot="confirmation"]').exists()).toBe(false);
		expect(wrapper.text()).toContain("Raised it");
		expect(wrapper.get('[data-slot="approval-settled"]').text()).toBe("On Map.pdf");
		await button("Lower it")!.trigger("click");
		expect(undo).toHaveBeenCalledWith("flag-1");
	});

	it("shows a call that finished without its work, and has no action for it", () => {
		const { wrapper, button } = draw(done("gone"));
		expect(wrapper.text()).toContain("It went away.");
		expect(button("Lower it")).toBeUndefined();
	});

	it("shows the error of a call that failed", () => {
		const { wrapper } = draw({ type: "tool-raise", toolCallId: "c1", state: "output-error", input: { name: "flag" }, errorText: "The rope broke." });
		expect(wrapper.text()).toContain("Did not raise it");
		expect(wrapper.text()).toContain("The rope broke.");
	});
});
