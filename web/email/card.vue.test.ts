// @vitest-environment happy-dom
/**
 * send_email in a reply, drawn by its registered web Tool: the approval card visibly shows recipient, subject and
 * attached filenames by default, toggles full message body, answers approve/deny, and renders
 * completed, denied, error and streaming states.
 */
import { mount } from "@vue/test-utils";
import type { UIMessage } from "ai";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, defineComponent, h, ref } from "vue";
import { webToolRegistry } from "../tools/builtins";
import { drawWith } from "../tools/drawings";
import * as renderers from "../tools/renderers";
import { CHAT_FILES_KEY, extractChatFiles } from "./approval";

const mocks = vi.hoisted(() => ({
	email: "priya.nair@example.com" as string | undefined,
}));

vi.mock("../account", () => ({
	me: computed(() => (mocks.email ? { user: { id: "u1", email: mocks.email, name: "Priya Nair" } } : null)),
}));

vi.mock("frappe-ui", () => ({ Button: { render: () => null } }));
vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h } = await import("vue");
	const shows = (name: string) =>
		defineComponent({
			name,
			setup:
				(_, { slots, attrs }) =>
				() =>
					h("div", { "data-stub": name, ...attrs }, slots.default?.()),
		});
	return {
		getToolName: (part: { type: string }) => part.type.replace(/^tool-/, ""),
		Confirmation: shows("Confirmation"),
		ConfirmationActions: shows("ConfirmationActions"),
		ConfirmationTitle: defineComponent({
			name: "ConfirmationTitle",
			props: { title: String },
			setup:
				(props, { slots }) =>
				() =>
					h("div", { "data-stub": "ConfirmationTitle" }, [h("strong", props.title), slots.description?.()]),
		}),
		ConfirmationAction: defineComponent({
			name: "ConfirmationAction",
			inheritAttrs: false,
			setup:
				(_, { attrs }) =>
				() =>
					h(
						"button",
						{
							type: "button",
							"data-stub": "ConfirmationAction",
							"data-label": String(attrs.label ?? ""),
							onClick: () => (attrs.onClick as (() => void) | undefined)?.(),
						},
						String(attrs.label ?? ""),
					),
		}),
		MessageResponse: defineComponent({
			name: "MessageResponse",
			props: { content: String },
			setup: (props) => () => h("div", { "data-stub": "MessageResponse" }, props.content),
		}),
		Tool: shows("Tool"),
		ToolContent: shows("ToolContent"),
		ToolHeader: defineComponent({
			name: "ToolHeader",
			props: { title: String, toolName: String, state: String },
			setup: (props) => () => h("div", { "data-stub": "ToolHeader", "data-tool-name": props.toolName, "data-state": props.state }, props.title),
		}),
		ToolOutput: defineComponent({
			name: "ToolOutput",
			props: { errorText: String },
			setup: (props) => () => h("div", { "data-stub": "ToolOutput" }, props.errorText),
		}),
	};
});

afterEach(() => {
	mocks.email = "priya.nair@example.com";
});

describe("extractChatFiles", () => {
	it("maps uploaded files and Python output files to their filenames", () => {
		const messages: UIMessage[] = [
			{
				id: "m1",
				role: "user",
				parts: [{ type: "file", url: "/api/files/up1", mediaType: "application/pdf", filename: "Invoice.pdf" }],
			},
			{
				id: "m2",
				role: "assistant",
				parts: [
					{
						type: "tool-run_python",
						toolCallId: "py1",
						state: "output-available",
						input: { code: "print(1)" },
						output: {
							ok: true,
							files: [{ file_id: "gen1", name: "/work/outputs/Summary.pdf", url: "/api/files/gen1", media_type: "application/pdf", size: 4200 }],
						},
					} as unknown as UIMessage["parts"][number],
				],
			},
		];
		const map = extractChatFiles(messages);
		expect(map.get("up1")).toEqual({ name: "Invoice.pdf" });
		expect(map.get("gen1")).toEqual({ name: "Summary.pdf", size: 4200 });
	});

	it("gives a file with no name a plain one, and leaves out what is not a chat file", () => {
		const python = (toolCallId: string, output: unknown) => ({ type: "tool-run_python", toolCallId, state: "output-available", input: {}, output });
		const parts = [
			{ type: "file", url: "/api/files/up1", mediaType: "application/pdf" },
			{ type: "file", url: "https://elsewhere.example/up2", mediaType: "application/pdf", filename: "Elsewhere.pdf" },
			python("py1", { files: [{ url: "/api/files/gen1" }, { name: "no-id.pdf" }, { name: "away.pdf", url: "https://elsewhere.example/gen2" }, null] }),
			python("py2", "Python stopped."),
		] as unknown as UIMessage["parts"];
		expect([...extractChatFiles([{ id: "m1", role: "assistant", parts }])]).toEqual([
			["up1", { name: "Attached file" }],
			["gen1", { name: "Generated file" }],
		]);
	});
});

describe("send_email", () => {
	const tool = webToolRegistry.get("send_email")!;
	drawWith(renderers);

	const files = computed(
		() =>
			new Map([
				["f1", { name: "Q4 Report.pdf" }],
				["f2", { name: "Chart.png" }],
			]),
	);

	function mountPart(part: ToolMessagePart, answers: { onApprove?: () => void; onDeny?: () => void } = {}) {
		return mount(tool.renderer!, {
			props: { part, ...answers },
			global: { provide: { [CHAT_FILES_KEY as symbol]: files } },
		});
	}

	it("shows recipient, subject and attached filenames visibly by default and toggles the message body", async () => {
		const part: ToolMessagePart = {
			type: "tool-send_email",
			toolCallId: "c1",
			state: "approval-requested",
			approval: { id: "a1" },
			input: { subject: "Q4 Report", body: "Please find the **Q4 report** attached.", fileIds: ["f1", "/api/files/f2"] },
		};
		const onApprove = vi.fn<() => void>();
		const onDeny = vi.fn<() => void>();
		const wrapper = mountPart(part, { onApprove, onDeny });

		expect(wrapper.text()).toContain("Send email “Q4 Report”?");
		expect(wrapper.get('[data-slot="email-to"]').text()).toBe("To priya.nair@example.com");
		expect(wrapper.get('[data-slot="email-attachments"]').text()).toContain("Attachments: Q4 Report.pdf, Chart.png");
		expect(wrapper.find('[data-slot="email-body"]').exists()).toBe(false);

		const toggle = wrapper.findAll("button").find((b) => b.text() === "Show message")!;
		await toggle.trigger("click");
		expect(wrapper.get('[data-slot="email-body"]').text()).toContain("Please find the **Q4 report** attached.");
		expect(toggle.text()).toBe("Hide message");

		await wrapper.get('[data-stub="ConfirmationAction"][data-label="Deny"]').trigger("click");
		expect(onDeny).toHaveBeenCalledOnce();
		expect(onApprove).not.toHaveBeenCalled();
		await wrapper.get('[data-stub="ConfirmationAction"][data-label="Approve"]').trigger("click");
		expect(onApprove).toHaveBeenCalledOnce();
	});

	it("asks plainly without a subject, a message or files, and names a file it does not know by its id", () => {
		const bare = mountPart({ type: "tool-send_email", toolCallId: "c1", state: "approval-requested", approval: { id: "a1" }, input: { subject: "  " } });
		expect(bare.text()).toContain("Send this email?");
		expect(bare.find('[data-slot="email-attachments"]').exists()).toBe(false);
		expect(bare.find("button[aria-expanded]").exists()).toBe(false);

		const unknown = mountPart({ type: "tool-send_email", toolCallId: "c2", state: "approval-requested", approval: { id: "a2" }, input: { fileIds: ["gone"] } });
		expect(unknown.get('[data-slot="email-attachments"]').text()).toContain("Attachment: gone");
	});

	it("does not say Sent when the call finished without sending", () => {
		const reason = 'Tool "send_email" is no longer available, so the call did not run.';
		const unsent = mountPart({
			type: "tool-send_email",
			toolCallId: "c1",
			state: "output-available",
			input: { subject: "Weekly brief", body: "Hi" },
			output: reason,
		});
		expect(unsent.get('[data-stub="ToolHeader"]').text()).toBe("Email “Weekly brief” may not have been sent");
		expect(unsent.get('[data-stub="ToolOutput"]').text()).toBe(reason);
	});

	it("renders settled sent, denied, error and streaming states", () => {
		const sent = mountPart({
			type: "tool-send_email",
			toolCallId: "c1",
			state: "output-available",
			input: { subject: "Weekly brief", body: "Hi" },
			output: { sent: true, to: "priya.nair@example.com", subject: "Weekly brief", attachments: [{ id: "f1", name: "Q4 Report.pdf", size: 1200 }] },
		});
		expect(sent.get('[data-stub="ToolHeader"]').text()).toBe("Sent email “Weekly brief”");
		expect(sent.get('[data-slot="email-details"]').text()).toContain("To priya.nair@example.com");
		expect(sent.get('[data-slot="email-details"]').text()).toContain("Attachment: Q4 Report.pdf");

		const denied = mountPart({
			type: "tool-send_email",
			toolCallId: "c2",
			state: "output-denied",
			approval: { id: "a2", approved: false },
			input: { subject: "Weekly brief", body: "Hi" },
		});
		expect(denied.get('[data-stub="ToolHeader"]').text()).toBe("Did not send email “Weekly brief”");

		const failed = mountPart({
			type: "tool-send_email",
			toolCallId: "c3",
			state: "output-error",
			input: { subject: "Weekly brief", body: "Hi" },
			errorText: "Attachments exceed the 15 MB total limit.",
		});
		expect(failed.get('[data-stub="ToolHeader"]').text()).toBe("Could not send email “Weekly brief”");
		expect(failed.get('[data-stub="ToolOutput"]').text()).toContain("15 MB");

		const streaming: ToolMessagePart = { type: "tool-send_email", toolCallId: "c4", state: "input-streaming", input: undefined };
		expect(tool.label?.(streaming, { messages: [], connectorLabel: () => undefined })).toEqual({ title: "Sending an email", action: "write", icon: "lucide-mail" });
	});
});
