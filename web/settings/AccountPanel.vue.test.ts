// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { ApiError } from "../api";
import type { ConnectedApp } from "../oauth";

const state = vi.hoisted(() => ({
	me: null as ReturnType<typeof ref<{ user: { email: string; role: string } } | null>> | null,
	signOut: vi.fn<() => void>(),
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
	const SettingsRow = vue.defineComponent({
		name: "SettingsRow",
		props: { title: { type: String, default: "" }, description: { type: String, default: "" } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-row": props.title }, [props.title, " ", props.description, " ", slots.default?.()]),
	});
	return { Button, Alert, Badge, SettingsRow };
});

vi.mock("frappe-ui", () => stubs);
vi.mock("../account", () => ({
	get me() {
		return state.me ?? ref(null);
	},
	signOut: () => {
		state.signOut();
	},
}));
vi.mock("../oauth", () => ({
	listConnectedApps: () => state.listConnectedApps(),
	disconnectApp: (id: string) => state.disconnectApp(id),
}));
vi.mock("./PanelHeader.vue", () => ({ default: { props: ["title"], template: "<h2>{{ title }}</h2>" } }));
vi.mock("./PanelBody.vue", () => ({ default: { template: "<div><slot /></div>" } }));

import AccountPanel from "./AccountPanel.vue";

const FIRST_APP: ConnectedApp = {
	id: "grant-1",
	clientId: "claude-code",
	clientName: "Claude Code",
	clientUri: "https://claude.ai",
	scopes: ["openid", "mcp:read", "mcp:write", "offline_access", "custom:scope"],
	createdAt: "2026-12-01T00:00:00.000Z",
	updatedAt: "2026-12-10T00:00:00.000Z",
};

function findButton(wrapper: { findAll: (selector: string) => { text: () => string; trigger: (event: string) => Promise<void> }[] }, label: string) {
	const button = wrapper.findAll("button").find((b) => b.text() === label);
	if (button === undefined) throw new Error(`Expected button "${label}"`);
	return button;
}

describe("AccountPanel.vue", () => {
	beforeEach(() => {
		state.me = ref({ user: { email: "boss@acme.test", role: "admin" } });
		state.signOut.mockReset();
		state.listConnectedApps.mockReset();
		state.disconnectApp.mockReset();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: vi.fn().mockResolvedValue(undefined) },
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("shows MCP URL for org admins, copies it, renders connected apps, and disconnects an app", async () => {
		vi.useFakeTimers();
		state.listConnectedApps.mockResolvedValue([FIRST_APP]);
		state.disconnectApp.mockResolvedValue(undefined);

		const wrapper = mount(AccountPanel);
		await flushPromises();

		expect(wrapper.text()).toContain("boss@acme.test");
		expect(wrapper.text()).toContain("/mcp");
		expect(wrapper.text()).toContain("Claude Code");
		expect(wrapper.text()).toContain("Read");
		expect(wrapper.text()).toContain("Write");
		expect(wrapper.text()).toContain("Auto-refresh");
		expect(wrapper.text()).toContain("custom:scope");

		await findButton(wrapper, "Copy URL").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Copied");
		vi.advanceTimersByTime(2000);
		await flushPromises();
		expect(wrapper.text()).toContain("Copy URL");

		await findButton(wrapper, "Disconnect").trigger("click");
		await flushPromises();
		expect(state.disconnectApp).toHaveBeenCalledWith("grant-1");
		expect(wrapper.text()).toContain("No external apps connected.");
	});

	it("hides MCP row for non-admins, recovers from load/404 errors, and surfaces disconnect errors", async () => {
		state.me = ref({ user: { email: "member@acme.test", role: "user" } });
		state.listConnectedApps.mockRejectedValueOnce(new Error("Network offline"));

		const wrapper = mount(AccountPanel);
		await flushPromises();

		expect(wrapper.text()).not.toContain("MCP server");
		expect(wrapper.text()).toContain("Network offline");

		state.listConnectedApps.mockResolvedValueOnce([FIRST_APP]);
		await findButton(wrapper, "Try again").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Claude Code");

		state.disconnectApp.mockRejectedValueOnce(new ApiError("Not found", 404));
		state.listConnectedApps.mockResolvedValueOnce([{ ...FIRST_APP, id: "grant-2", clientName: "Cursor", updatedAt: "not-a-date" }]);
		await findButton(wrapper, "Disconnect").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Cursor");

		state.disconnectApp.mockRejectedValueOnce(new Error("Server busy"));
		await findButton(wrapper, "Disconnect").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Server busy");
	});
});
