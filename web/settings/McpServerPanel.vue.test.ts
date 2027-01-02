// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { McpToolset } from "../../shared/mcp-auth";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import type { ConnectedApp } from "../oauth";

const state = vi.hoisted(() => ({
	me: null as ReturnType<typeof ref<{ user: { email: string; role: string }; mcp?: { enabled: boolean; toolsets: McpToolset[]; toolCount: number } } | null>> | null,
	listConnectedApps: vi.fn<() => Promise<ConnectedApp[]>>(),
	disconnectApp: vi.fn<(id: string) => Promise<void>>(),
}));

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, loading: Boolean, disabled: Boolean },
		emits: ["click"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", disabled: props.disabled, onClick: () => emit("click") }, props.label),
	});
	const Alert = vue.defineComponent({
		name: "Alert",
		props: { title: { type: String, default: "" }, description: { type: String, default: "" } },
		setup: (props) => () => vue.h("div", { "data-alert": props.title }, `${props.title}: ${props.description}`),
	});
	const Badge = vue.defineComponent({
		name: "Badge",
		props: { label: { type: String, default: "" } },
		setup: (props) => () => vue.h("span", { "data-badge": props.label }, props.label),
	});
	const Switch = vue.defineComponent({
		name: "Switch",
		props: { modelValue: Boolean },
		emits: ["update:modelValue"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h("input", {
					...attrs,
					type: "checkbox",
					checked: props.modelValue,
					onChange: () => emit("update:modelValue", !props.modelValue),
				}),
	});
	const TabButtons = vue.defineComponent({
		name: "TabButtons",
		props: { modelValue: { type: String, default: "" }, options: { type: Array as () => { value: string; label: string }[], default: () => [] } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h(
					"div",
					{ "data-stub": "TabButtons" },
					props.options.map((option) => vue.h("button", { type: "button", "data-client-tab": option.value, onClick: () => emit("update:modelValue", option.value) }, option.label)),
				),
	});
	const Skeleton = vue.defineComponent({
		name: "Skeleton",
		setup: () => () => vue.h("div", { "data-stub": "Skeleton" }),
	});
	return { Button, Alert, Badge, Skeleton, Switch, TabButtons };
});

vi.mock("frappe-ui", () => stubs);
vi.mock("../account", () => ({
	get me() {
		return state.me ?? ref(null);
	},
}));
vi.mock("../oauth", () => ({
	listConnectedApps: () => state.listConnectedApps(),
	disconnectApp: (id: string) => state.disconnectApp(id),
}));
vi.mock("./PanelHeader.vue", () => ({
	default: {
		props: ["title", "description"],
		template: "<div><h2>{{ title }}</h2><p>{{ description }}</p><slot name='actions' /></div>",
	},
}));
vi.mock("./PanelBody.vue", () => ({ default: { template: "<div><slot /></div>" } }));

import McpServerPanel from "./McpServerPanel.vue";

const CLAUDE_APP: ConnectedApp = {
	id: "grant-1",
	clientId: "claude-code",
	clientName: "Claude Code",
	clientUri: "https://claude.ai",
	scopes: ["openid", "mcp:read", "mcp:write", "offline_access"],
	createdAt: "2026-12-01T00:00:00.000Z",
	updatedAt: "2026-12-10T00:00:00.000Z",
};

function findButton(wrapper: { findAll: (selector: string) => { text: () => string; trigger: (event: string) => Promise<void> }[] }, label: string) {
	const button = wrapper.findAll("button").find((b) => b.text() === label);
	if (button === undefined) throw new Error(`Expected button "${label}"`);
	return button;
}

describe("McpServerPanel.vue", () => {
	const writeText = vi.fn().mockResolvedValue(undefined);

	beforeEach(() => {
		setAppName("Acme AI");
		state.me = ref({
			user: { email: "boss@acme.test", role: "admin" },
			mcp: { enabled: true, toolsets: ["reports", "people", "teams", "config", "skills"], toolCount: 24 },
		});
		state.listConnectedApps.mockReset().mockResolvedValue([CLAUDE_APP]);
		state.disconnectApp.mockReset().mockResolvedValue(undefined);
		writeText.mockReset().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	});

	afterEach(() => {
		setAppName(DEFAULT_APP_NAME);
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("builds narrowed MCP URLs, updates white-labeled client setup snippets, copies them, and manages connected apps", async () => {
		vi.useFakeTimers();
		const wrapper = mount(McpServerPanel);
		await flushPromises();

		expect(wrapper.text()).toContain("24 tools");
		expect(wrapper.get("[data-slot='mcp-url']").text()).toBe(`${location.origin}/mcp`);
		expect(wrapper.get("[data-slot='mcp-snippet']").text()).toContain(`claude mcp add --transport http acme-ai "${location.origin}/mcp"`);
		expect(wrapper.text()).toContain("platform-admin");
		expect(wrapper.text()).toContain("Claude Code");

		// Enable read-only mode and narrow toolsets to reports + people.
		await wrapper.get("input[type='checkbox']").trigger("change");
		await wrapper.get("[data-toolset='teams']").trigger("click");
		await wrapper.get("[data-toolset='config']").trigger("click");
		await wrapper.get("[data-toolset='skills']").trigger("click");
		const narrowed = `${location.origin}/mcp?read_only=true&toolsets=reports,people`;
		expect(wrapper.get("[data-slot='mcp-url']").text()).toBe(narrowed);
		expect(wrapper.text()).toContain("24 tools · filtered");

		// Prevents deselecting the last remaining toolset.
		await wrapper.get("[data-toolset='people']").trigger("click");
		await wrapper.get("[data-toolset='reports']").trigger("click");
		expect(wrapper.get("[data-slot='mcp-url']").text()).toBe(`${location.origin}/mcp?read_only=true&toolsets=reports`);

		// Switch setup tabs (Cursor, Codex, Generic OAuth).
		await wrapper.get("[data-client-tab='cursor']").trigger("click");
		expect(wrapper.get("[data-slot='mcp-snippet']").text()).toContain('"mcpServers"');
		expect(wrapper.get("[data-slot='mcp-snippet']").text()).toContain('"acme-ai"');

		await wrapper.get("[data-client-tab='codex']").trigger("click");
		expect(wrapper.get("[data-slot='mcp-snippet']").text()).toContain("codex mcp add acme-ai --url");

		await wrapper.get("[data-client-tab='oauth']").trigger("click");
		expect(wrapper.get("[data-slot='mcp-snippet']").text()).toContain("OAuth 2.1 + PKCE");

		// Copy URL & Copy snippet both hit clipboard and reset after 2s.
		await findButton(wrapper, "Copy URL").trigger("click");
		await flushPromises();
		expect(writeText).toHaveBeenCalledWith(`${location.origin}/mcp?read_only=true&toolsets=reports`);
		expect(wrapper.text()).toContain("Copied");

		await findButton(wrapper, "Copy").trigger("click");
		await flushPromises();
		expect(writeText).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(2000);
		await flushPromises();
		expect(wrapper.findAll("button").some((b) => b.text() === "Copy URL")).toBe(true);

		// Reset restores base URL.
		await findButton(wrapper, "Reset").trigger("click");
		expect(wrapper.get("[data-slot='mcp-url']").text()).toBe(`${location.origin}/mcp`);

		// Disconnect removes connected app.
		await findButton(wrapper, "Disconnect").trigger("click");
		await flushPromises();
		expect(state.disconnectApp).toHaveBeenCalledWith("grant-1");
		expect(wrapper.text()).toContain("No external apps connected.");

		wrapper.unmount();
	});
});
