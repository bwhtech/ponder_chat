// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { describe, expect, it, vi } from "vitest";

const { viewOnClick, aiStubs } = await vi.hoisted(async () => {
	const vue = await import("vue");
	const viewOnClick = vi.fn((event: MouseEvent) => event.preventDefault());
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({ name, setup: (_, { slots }) => () => vue.h(tag, { "data-stub": name }, slots.default?.()) });
	const ToolHeader = vue.defineComponent({
		name: "ToolHeader",
		props: { title: String, state: String, toolName: String, icon: String, streaming: Boolean, approved: Boolean, failed: Boolean },
		setup: (props) => () =>
			vue.h("div", { "data-stub": "tool-header", "data-failed": String(Boolean(props.failed)) }, props.title ?? ""),
	});
	const ToolOutput = vue.defineComponent({
		name: "ToolOutput",
		props: { output: null, errorText: String },
		setup: (props) => () => vue.h("div", { "data-stub": "tool-output" }, props.errorText ?? ""),
	});
	const CodeBlock = vue.defineComponent({
		name: "CodeBlock",
		props: { size: String, variant: String },
		setup: (props, { slots }) => () =>
			vue.h("div", { "data-stub": "code-block", "data-variant": props.variant ?? "default" }, slots.default?.()),
	});
	const CodeBlockContent = vue.defineComponent({
		name: "CodeBlockContent",
		props: { code: String, language: String },
		setup: (props) => () =>
			vue.h("pre", { "data-stub": "code-content", "data-lang": props.language ?? "" }, props.code ?? ""),
	});
	const CodeBlockCopyButton = vue.defineComponent({
		name: "CodeBlockCopyButton",
		props: { value: String },
		setup: () => () => vue.h("button", { type: "button", "data-stub": "copy" }),
	});
	const Attachment = vue.defineComponent({
		name: "Attachment",
		props: { name: String, size: Number, mediaType: String, url: String, download: String, state: String },
		setup: (props) => () => vue.h("a", { "data-stub": "attachment", href: props.url }, props.name ?? ""),
	});
	return {
		viewOnClick,
		aiStubs: {
			Attachment,
			CodeBlock,
			CodeBlockActions: slotted("CodeBlockActions"),
			CodeBlockContent,
			CodeBlockCopyButton,
			CodeBlockHeader: slotted("CodeBlockHeader"),
			CodeBlockTitle: slotted("CodeBlockTitle"),
			Tool: slotted("Tool"),
			ToolContent: slotted("ToolContent"),
			ToolHeader,
			ToolOutput,
		},
	};
});

vi.mock("frappe-ui-ai-elements", () => ({
	...aiStubs,
	useViewOnClick: () => viewOnClick,
	getToolPhase: (state: string, context: { streaming?: boolean; approved?: boolean; failed?: boolean } = {}) => {
		const streaming = context.streaming ?? true;
		if (state === "input-streaming") return streaming ? "preparing" : "stopped";
		if (state === "input-available") return streaming ? "running" : "stopped";
		if (state === "output-error") return "failed";
		if (state === "output-available") return context.failed ? "failed" : "done";
		return state;
	},
}));

import RunPythonPart from "./RunPythonPart.vue";

function makePart(overrides: Partial<ToolMessagePart> = {}): ToolMessagePart {
	return {
		type: "tool-run_python",
		toolCallId: "py-1",
		state: "output-available",
		input: { code: "print(1 + 1)" },
		output: { ok: true, stdout: "2\n" },
		...overrides,
	} as ToolMessagePart;
}

describe("RunPythonPart", () => {
	it("shows Running Python while preparing or streaming", () => {
		const preparing = mount(RunPythonPart, {
			props: { part: makePart({ state: "input-streaming", output: undefined }), streaming: true },
		});
		expect(preparing.get("[data-stub='tool-header']").text()).toBe("Running Python");

		const running = mount(RunPythonPart, {
			props: { part: makePart({ state: "input-available", output: undefined }), streaming: true },
		});
		expect(running.get("[data-stub='tool-header']").text()).toBe("Running Python");
	});

	it("shows stopped title when execution did not finish or was stopped", () => {
		const unfinished = mount(RunPythonPart, {
			props: { part: makePart({ state: "input-available", output: undefined }), streaming: false },
		});
		expect(unfinished.get("[data-stub='tool-header']").text()).toBe("Python did not finish");

		const stopped = mount(RunPythonPart, {
			props: {
				part: makePart({
					state: "output-available",
					output: { ok: false, error: "Execution was stopped by the user." },
				}),
			},
		});
		expect(stopped.get("[data-stub='tool-header']").text()).toBe("Python was stopped");
		expect(stopped.find("[data-stub='code-block'][data-variant='destructive']").exists()).toBe(true);
	});

	it("shows error title and stderr/error output when execution fails", () => {
		const withStderr = mount(RunPythonPart, {
			props: {
				part: makePart({
					input: undefined,
					output: { ok: false, stdout: "partial", stderr: "ZeroDivisionError" },
				}),
			},
		});
		expect(withStderr.get("[data-stub='tool-header']").text()).toBe("Python stopped with an error");
		expect(withStderr.find("[data-lang='python']").exists()).toBe(false);
		expect(withStderr.get("[data-lang='plaintext']").text()).toContain("ZeroDivisionError");

		const outputError = mount(RunPythonPart, {
			props: {
				part: makePart({
					state: "output-error",
					output: undefined,
					errorText: "Sandbox crashed",
				}),
			},
		});
		expect(outputError.get("[data-stub='tool-header']").text()).toBe("Python stopped with an error");
		expect(outputError.get("[data-stub='tool-output']").text()).toBe("Sandbox crashed");
	});

	it("renders code, printed stdout, inline images with click viewer, and downloadable attachments", async () => {
		viewOnClick.mockReset();
		const wrapper = mount(RunPythonPart, {
			props: {
				part: makePart({
					input: { code: "print('hi')" },
					output: {
						ok: true,
						stdout: "hi\n",
						files: [
							{ name: "chart.png", url: "/files/chart.png", media_type: "image/png", size: 1200 },
							{ name: "data.csv", url: "/files/data.csv", media_type: "text/csv", size: 340 },
						],
					},
				}),
			},
		});

		expect(wrapper.get("[data-stub='tool-header']").text()).toBe("Ran Python");
		expect(wrapper.get("[data-lang='python']").text()).toBe("print('hi')");
		expect(wrapper.get("[data-lang='plaintext']").text()).toBe("hi");

		const imgLink = wrapper.get("a[href='/files/chart.png']");
		expect(imgLink.get("img").attributes("alt")).toBe("chart.png");
		await imgLink.trigger("click");
		expect(viewOnClick).toHaveBeenCalledWith(expect.any(MouseEvent), {
			name: "chart.png",
			url: "/files/chart.png",
			mediaType: "image/png",
		});

		const attachment = wrapper.get("[data-stub='attachment']");
		expect(attachment.text()).toBe("data.csv");
		expect(attachment.attributes("href")).toBe("/files/data.csv");
	});
});
