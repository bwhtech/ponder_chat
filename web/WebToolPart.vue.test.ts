// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { describe, expect, it, vi } from "vitest";

const aiStubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({ name, setup: (_, { slots }) => () => vue.h(tag, { "data-stub": name }, slots.default?.()) });
	const ToolHeader = vue.defineComponent({
		name: "ToolHeader",
		props: { title: String, state: String, toolName: String, icon: String, streaming: Boolean, approved: Boolean, failed: Boolean },
		setup: (props) => () =>
			vue.h("div", { "data-stub": "tool-header", "data-icon": props.icon ?? "", "data-failed": String(Boolean(props.failed)) }, props.title ?? ""),
	});
	const ToolOutput = vue.defineComponent({
		name: "ToolOutput",
		props: { output: null, errorText: String },
		setup: (props) => () => vue.h("div", { "data-stub": "tool-output" }, props.errorText ?? ""),
	});
	const Source = vue.defineComponent({
		name: "Source",
		props: { href: String, title: String },
		setup: (props) => () => vue.h("a", { "data-stub": "source", href: props.href }, props.title ?? ""),
	});
	return {
		Source,
		Tool: slotted("Tool"),
		ToolContent: slotted("ToolContent"),
		ToolHeader,
		ToolOutput,
	};
});

vi.mock("frappe-ui-ai-elements", () => ({
	...aiStubs,
	getToolName: (part: ToolMessagePart) => (part.type.startsWith("tool-") ? part.type.slice(5) : part.type),
	getToolPhase: (state: string, context: { streaming?: boolean; approved?: boolean; failed?: boolean } = {}) => {
		const streaming = context.streaming ?? true;
		if (state === "input-streaming") return streaming ? "preparing" : "stopped";
		if (state === "input-available") return streaming ? "running" : "stopped";
		if (state === "output-error") return "failed";
		if (state === "output-available") return context.failed ? "failed" : "done";
		return state;
	},
}));

import OfferWebSearchPart from "./OfferWebSearchPart.vue";
import WebToolPart from "./WebToolPart.vue";

function makePart(overrides: Partial<ToolMessagePart>): ToolMessagePart {
	return {
		type: "tool-web_search",
		toolCallId: "w-1",
		state: "output-available",
		input: { query: "vitest vue" },
		output: { results: [] },
		...overrides,
	} as ToolMessagePart;
}

describe("WebToolPart", () => {
	it("renders web_search states: running, stopped, failed, output-error, and results", () => {
		const running = mount(WebToolPart, {
			props: { part: makePart({ state: "input-streaming", output: undefined }), streaming: true },
		});
		expect(running.get("[data-stub='tool-header']").text()).toBe("Searching “vitest vue”");
		expect(running.get("[data-stub='tool-header']").attributes("data-icon")).toBe("lucide-search");
		expect(running.findAll("[data-stub='source']")).toHaveLength(0);

		const stopped = mount(WebToolPart, {
			props: { part: makePart({ state: "input-available", output: undefined }), streaming: false },
		});
		expect(stopped.get("[data-stub='tool-header']").text()).toBe("Did not finish “vitest vue”");

		const failedOutput = mount(WebToolPart, {
			props: { part: makePart({ output: { error: "Search service unavailable" } }) },
		});
		expect(failedOutput.get("[data-stub='tool-header']").text()).toBe("Could not search “vitest vue”");
		expect(failedOutput.text()).toContain("Search service unavailable");

		const outputError = mount(WebToolPart, {
			props: { part: makePart({ state: "output-error", output: undefined, errorText: "Network timeout", input: undefined }) },
		});
		expect(outputError.get("[data-stub='tool-header']").text()).toBe("Could not search “”");
		expect(outputError.get("[data-stub='tool-output']").text()).toBe("Network timeout");

		const success = mount(WebToolPart, {
			props: {
				part: makePart({
					output: {
						results: [
							{ title: "Vitest", url: "https://vitest.dev" },
							{ title: "Vue", url: "https://vuejs.org" },
						],
					},
				}),
			},
		});
		expect(success.get("[data-stub='tool-header']").text()).toBe("Searched “vitest vue”");
		const sources = success.findAll("[data-stub='source']");
		expect(sources).toHaveLength(2);
		expect(sources[0]?.attributes("href")).toBe("https://vitest.dev");
		expect(sources[0]?.text()).toBe("Vitest");
	});

	it("renders web_fetch states including hostname stripping, invalid URL fallback, error, and source link", () => {
		const fetchSuccess = mount(WebToolPart, {
			props: {
				part: makePart({
					type: "tool-web_fetch",
					input: { url: "https://www.example.com/docs" },
					output: { url: "https://www.example.com/docs", title: "Example Docs" },
				}),
			},
		});
		expect(fetchSuccess.get("[data-stub='tool-header']").text()).toBe("Read example.com");
		expect(fetchSuccess.get("[data-stub='tool-header']").attributes("data-icon")).toBe("lucide-globe");
		expect(fetchSuccess.get("[data-stub='source']").text()).toBe("Example Docs");

		const fetchRunning = mount(WebToolPart, {
			props: {
				part: makePart({
					type: "tool-web_fetch",
					state: "input-available",
					input: { url: "not a valid url" },
					output: undefined,
				}),
				streaming: true,
			},
		});
		expect(fetchRunning.get("[data-stub='tool-header']").text()).toBe("Reading not a valid url");

		const fetchFailed = mount(WebToolPart, {
			props: {
				part: makePart({
					type: "tool-web_fetch",
					input: { url: "https://example.org" },
					output: { url: "https://example.org", error: "404 Not Found" },
				}),
			},
		});
		expect(fetchFailed.get("[data-stub='tool-header']").text()).toBe("Could not read example.org");
		expect(fetchFailed.findAll("[data-stub='source']")).toHaveLength(0);
		expect(fetchFailed.text()).toContain("404 Not Found");
	});
});

describe("OfferWebSearchPart", () => {
	it("renders with missing subject and without subject", () => {
		const withMissing = mount(OfferWebSearchPart, {
			props: {
				part: {
					type: "tool-offer_web_search",
					toolCallId: "o-1",
					state: "output-available",
					input: { missing: "  2026 tax brackets  " },
					output: {},
				} as ToolMessagePart,
			},
		});
		expect(withMissing.get("[data-stub='tool-header']").text()).toBe("Not in Sources · 2026 tax brackets");
		expect(withMissing.text()).toContain("Web search is off in this chat");

		const withoutMissing = mount(OfferWebSearchPart, {
			props: {
				part: {
					type: "tool-offer_web_search",
					toolCallId: "o-2",
					state: "output-available",
					input: undefined,
					output: {},
				} as ToolMessagePart,
			},
		});
		expect(withoutMissing.get("[data-stub='tool-header']").text()).toBe("Not in Sources");
	});
});
