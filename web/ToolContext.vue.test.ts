// @vitest-environment happy-dom
/** Replies inside ToolContext.vue, from the app's registry of web Tools. */
import { flushPromises, mount } from "@vue/test-utils";
import type { UIMessage } from "ai";
import { ToolPart, type ToolLabeler, type ToolMessagePart } from "frappe-ui-ai-elements";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, type Component, type PropType } from "vue";
import { connectors } from "./connectors/api";
import ToolContext from "./ToolContext.vue";
import { webToolRegistry } from "./tools/builtins";

/** The library's components, plain: a Button is a <button>, and the others show their text and slots. */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return { Button: defineComponent({ name: "Button", props: { label: String }, setup: (props) => () => h("button", { type: "button" }, props.label) }) };
});
vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h, inject, provide } = await import("vue");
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
		getToolIcon: () => "lucide-wrench",
		provideToolRenderers: (renderers: Record<string, Component>, { approvals }: { approvals: string[] }) => provide("renderers", { renderers, approvals }),
		provideToolLabels: (labeler: ToolLabeler) => provide("labels", labeler),
		/** As the library's: a tool's own drawing asks for approval only when it is named for it. */
		ToolPart: defineComponent({
			name: "ToolPart",
			props: { part: { type: Object as PropType<ToolMessagePart>, required: true } },
			emits: ["approve", "deny"],
			setup(props, { emit }) {
				const { renderers, approvals } = inject<{ renderers: Record<string, Component>; approvals: string[] }>("renderers")!;
				const labels = inject<ToolLabeler>("labels")!;
				return () => {
					const { part } = props;
					const name = part.type.slice("tool-".length);
					const label = labels(name, part);
					if (part.state === "approval-requested") {
						const { id } = part.approval;
						if (!approvals.includes(name)) return h("p", label?.question);
						return h(renderers[name]!, { part, onApprove: () => emit("approve", id), onDeny: () => emit("deny", id) });
					}
					return renderers[name] ? h(renderers[name], { part }) : h("p", label?.title ?? name);
				};
			},
		}),
	};
});

const reply = (...parts: unknown[]): UIMessage => ({ id: "r", role: "assistant", parts: parts as UIMessage["parts"] });
const email = {
	type: "tool-send_email",
	toolCallId: "e1",
	state: "approval-requested",
	approval: { id: "ap-email" },
	input: { subject: "Q4", body: "Attached.", fileIds: ["f1"] },
};
const upload: UIMessage = { id: "u", role: "user", parts: [{ type: "file", url: "/api/files/f1", mediaType: "application/pdf", filename: "Report.pdf" }] };

function draw(messages: UIMessage[]) {
	const onApprove = vi.fn<(id: string) => void>();
	const onDeny = vi.fn<(id: string) => void>();
	const wrapper = mount(ToolContext, {
		props: { messages },
		slots: { default: () => h(ToolPart, { part: messages.at(-1)!.parts[0] as ToolMessagePart, onApprove, onDeny }) },
	});
	const button = (text: string) => wrapper.findAll("button").find((each) => each.text() === text);
	return { wrapper, button, onApprove, onDeny };
}

beforeEach(() => {
	connectors.value = [];
});

describe("ToolContext", () => {
	it("asks about an email on its own card, with the chat's file names, and answers for that call", async () => {
		const { wrapper, button, onApprove, onDeny } = draw([upload, reply(email)]);
		expect(wrapper.text()).toContain("Send email “Q4”?");
		expect(wrapper.get('[data-slot="email-attachments"]').text()).toContain("Attachment: Report.pdf");
		await button("Approve")!.trigger("click");
		expect(onApprove.mock.calls).toEqual([["ap-email"]]);
		await button("Deny")!.trigger("click");
		expect(onDeny.mock.calls).toEqual([["ap-email"]]);
	});

	it("asks about a page read in the library's own card, with the address", () => {
		const { wrapper } = draw([
			reply({ type: "tool-web_fetch", toolCallId: "w1", state: "approval-requested", approval: { id: "ap-web" }, input: { url: "https://tea.example/list" } }),
		]);
		expect(wrapper.text()).toContain("https://tea.example/list");
	});

	it("labels the steps the library draws", () => {
		const listed = draw([reply({ type: "tool-list_schedules", toolCallId: "l1", state: "output-available", input: {}, output: [] })]);
		expect(listed.wrapper.text()).toContain("Checked your schedules");
		const searched = draw([reply({ type: "tool-connector_search", toolCallId: "s1", state: "output-available", input: { query: "issues" }, output: [] })]);
		expect(searched.wrapper.text()).toContain("Searched connectors for “issues”");
	});

	it("draws a tool that is registered later, and stops when it goes", async () => {
		const { wrapper } = draw([reply({ type: "tool-late_tool", toolCallId: "t1", state: "output-available", input: {}, output: {} })]);
		expect(wrapper.text()).not.toContain("Drawn late");
		const remove = webToolRegistry.register({ name: "late_tool", display: "card", renderer: defineComponent({ render: () => h("p", "Drawn late") }) });
		await flushPromises();
		expect(wrapper.text()).toContain("Drawn late");
		remove();
		await flushPromises();
		expect(wrapper.text()).not.toContain("Drawn late");
	});
});
