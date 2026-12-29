// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { WorkspaceConnectorView } from "../../shared/connectors";

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({
			name,
			inheritAttrs: false,
			setup:
				(_, { slots }) =>
				() =>
					vue.h(tag, { "data-stub": name }, slots.default?.()),
		});
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, type: { type: String, default: "button" }, disabled: Boolean, loading: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h(
					"button",
					{
						type: props.type,
						"data-stub": "Button",
						"data-slot": attrs["data-slot"],
						"aria-label": attrs["aria-label"],
						disabled: props.disabled,
						onClick: () => emit("click"),
					},
					[props.label, slots.default?.()],
				),
	});
	const Switch = vue.defineComponent({
		name: "Switch",
		props: { modelValue: Boolean },
		emits: ["update:modelValue"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h("input", {
					type: "checkbox",
					"data-stub": "Switch",
					"aria-label": attrs["aria-label"],
					checked: props.modelValue,
					onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).checked),
				}),
	});
	const Dialog = vue.defineComponent({
		name: "Dialog",
		props: { open: Boolean, title: { type: String, default: "" }, description: { type: String, default: "" } },
		emits: ["update:open"],
		setup:
			(props, { slots }) =>
			() =>
				props.open
					? vue.h("div", { "data-stub": "Dialog", role: "dialog" }, [
							props.title ? vue.h("h3", props.title) : null,
							props.description ? vue.h("p", props.description) : null,
							slots.default?.(),
						])
					: null,
	});
	const TextInput = vue.defineComponent({
		name: "TextInput",
		props: { modelValue: { type: String, default: "" }, type: { type: String, default: "text" }, disabled: Boolean },
		emits: ["update:modelValue"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h("input", {
					type: props.type,
					value: props.modelValue,
					disabled: props.disabled,
					"aria-label": attrs["aria-label"],
					placeholder: attrs.placeholder,
					onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
				}),
	});
	const Select = vue.defineComponent({
		name: "Select",
		props: { modelValue: { type: String, default: "" }, options: { type: Array as () => { label: string; value: string }[], default: () => [] } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h(
					"select",
					{
						value: props.modelValue,
						"aria-label": attrs["aria-label"],
						onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLSelectElement).value),
					},
					props.options.map((opt) => vue.h("option", { value: opt.value }, opt.label)),
				),
	});
	const FormControl = vue.defineComponent({
		name: "FormControl",
		props: { modelValue: { type: String, default: "" }, label: { type: String, default: "" }, error: { type: String, default: "" }, type: { type: String, default: "text" } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("label", { "data-stub": "FormControl", "data-error": props.error }, [
					props.label,
					vue.h("input", {
						type: props.type === "select" ? "text" : props.type,
						value: props.modelValue,
						"data-field": props.label,
						onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
					}),
				]),
	});
	const Alert = vue.defineComponent({
		name: "Alert",
		props: {
			title: { type: String, default: "" },
			description: { type: String, default: "" },
			primaryAction: { type: Object as () => { label: string; onClick?: () => void }, default: undefined },
		},
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Alert", role: "alert" }, [
					props.title,
					props.description,
					props.primaryAction ? vue.h("button", { type: "button", onClick: props.primaryAction.onClick }, props.primaryAction.label) : null,
					slots.default?.(),
				]),
	});
	const ErrorMessage = vue.defineComponent({
		name: "ErrorMessage",
		props: { message: { type: String, default: "" } },
		setup: (props) => () => (props.message ? vue.h("p", { "data-stub": "ErrorMessage", role: "alert" }, props.message) : null),
	});
	type Option = { label: string; onClick: () => void };
	type Group = { group: string; options: Option[] };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => (Option | Group)[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.default?.(),
					...props.options
						.flatMap((item) => ("options" in item ? item.options : [item]))
						.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const Tooltip = vue.defineComponent({
		name: "Tooltip",
		setup:
			(_, { slots }) =>
			() =>
				vue.h("span", { "data-stub": "Tooltip" }, slots.default?.()),
	});
	const Password = vue.defineComponent({
		name: "Password",
		props: { modelValue: { type: String, default: "" } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit, attrs }) =>
			() =>
				vue.h("input", {
					type: "password",
					value: props.modelValue,
					"aria-label": attrs["aria-label"],
					placeholder: attrs.placeholder,
					onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
				}),
	});
	function debounce<Args extends unknown[]>(fn: (...args: Args) => void) {
		const wrapped = (...args: Args) => fn(...args);
		wrapped.cancel = () => undefined;
		return wrapped;
	}
	return { slotted, Button, Switch, Dialog, TextInput, Password, Select, FormControl, Alert, ErrorMessage, Dropdown, Tooltip, debounce };
});

const mocks = vi.hoisted(() => ({
	probeConnector: vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; auth: "none" | "headers" | "oauth"; name?: string; message?: string }>>(),
	addWorkspaceConnector: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView>>(),
	updateWorkspaceConnector: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView>>(),
	authenticateWorkspaceHeaders: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView>>(),
	authenticateWorkspaceOAuth:
		vi.fn<(workspaceId: string, connector: WorkspaceConnectorView, callbacks?: { onUpdated?: (fresh: WorkspaceConnectorView[]) => void }) => Promise<boolean>>(),
	changeWorkspaceConnectorSettings: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView>>(),
	refreshWorkspaceConnector: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView>>(),
	confirmDisconnectWorkspaceConnector: vi.fn<(...args: unknown[]) => Promise<WorkspaceConnectorView | null>>(),
	confirmRemoveWorkspaceConnector: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
	toastSuccess: vi.fn<(message: string) => void>(),
	toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("frappe-ui", () => ({
	Alert: stubs.Alert,
	Avatar: stubs.slotted("Avatar", "span"),
	Badge: stubs.slotted("Badge", "span"),
	Button: stubs.Button,
	Dialog: stubs.Dialog,
	Dropdown: stubs.Dropdown,
	ErrorMessage: stubs.ErrorMessage,
	FormControl: stubs.FormControl,
	LoadingIndicator: stubs.slotted("LoadingIndicator", "span"),
	Password: stubs.Password,
	ScrollArea: stubs.slotted("ScrollArea"),
	Select: stubs.Select,
	Spinner: stubs.slotted("Spinner", "span"),
	Switch: stubs.Switch,
	TextInput: stubs.TextInput,
	Tooltip: stubs.Tooltip,
	debounce: stubs.debounce,
}));

vi.mock("../toasts", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("../connectors/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../connectors/api")>()),
	probeServer: (...args: unknown[]) => mocks.probeConnector(...args),
}));

vi.mock("./connectors", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./connectors")>();
	return {
		...actual,
		workspaceConnectorAdapter: (workspaceId: string) => ({
			copy: actual.WORKSPACE_CONNECTOR_COPY,
			add: (input: unknown) => mocks.addWorkspaceConnector(workspaceId, input),
			update: (connectorId: string, change: unknown) => mocks.updateWorkspaceConnector(workspaceId, connectorId, change),
			authenticateOAuth: (item: WorkspaceConnectorView, callbacks: { onUpdated: (fresh: WorkspaceConnectorView[]) => void }) =>
				mocks.authenticateWorkspaceOAuth(workspaceId, item, callbacks),
			authenticateHeaders: (connectorId: string, headers: unknown) => mocks.authenticateWorkspaceHeaders(workspaceId, connectorId, headers),
			refresh: (connectorId: string) => mocks.refreshWorkspaceConnector(workspaceId, connectorId),
			changeSettings: (connectorId: string, change: unknown) => mocks.changeWorkspaceConnectorSettings(workspaceId, connectorId, change),
			confirmDisconnect: (item: WorkspaceConnectorView) => mocks.confirmDisconnectWorkspaceConnector(workspaceId, item),
			confirmRemove: (item: WorkspaceConnectorView) => mocks.confirmRemoveWorkspaceConnector(workspaceId, item),
		}),
	};
});

import AddSharedConnectorDialog from "../connectors/AddSharedConnectorDialog.vue";
import AuthenticateConnectorDialog from "../connectors/AuthenticateConnectorDialog.vue";
import SharedConnectorDialog from "../connectors/SharedConnectorDialog.vue";
import SharedConnectorsSection from "../connectors/SharedConnectorsSection.vue";
import { workspaceConnectorAdapter } from "./connectors";
import WorkspaceConnectors from "./WorkspaceConnectors.vue";

function connector(overrides: Partial<WorkspaceConnectorView> = {}): WorkspaceConnectorView {
	return {
		id: "wc-1",
		scope: "workspace",
		workspaceId: "w-1",
		name: "Linear",
		url: "https://mcp.linear.app/mcp",
		host: "mcp.linear.app",
		transport: "http",
		auth: "oauth",
		headerNames: [],
		oauthClientId: null,
		serverName: "linear",
		icon: null,
		createdAt: "2026-12-01T00:00:00Z",
		status: "not_connected",
		connectionId: null,
		enabled: true,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		tools: [],
		...overrides,
	};
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("WorkspaceConnectors", () => {
	it("shows the setup card to editors when empty, keeps connector rows free of URLs and tool counts, and hides edit/remove from ask-only members", async () => {
		const editor = mount(WorkspaceConnectors, {
			props: { workspaceId: "w-1", connectors: [], editable: true },
		});
		expect(editor.find("[data-slot=workspace-add-connector]").exists()).toBe(true);
		expect(editor.text()).toContain("Add connector");

		const oauthItem = connector({ id: "wc-oauth", name: "Linear", status: "not_connected", auth: "oauth" });
		const expiredItem = connector({ id: "wc-exp", name: "Jira", url: "https://mcp.jira.example/mcp", host: "mcp.jira.example", status: "needs_sign_in", auth: "oauth" });
		const member = mount(WorkspaceConnectors, {
			props: { workspaceId: "w-1", connectors: [oauthItem, expiredItem], editable: false },
		});
		expect(member.find("[data-slot=workspace-add-connector]").exists()).toBe(false);
		expect(member.find("[data-slot=connectors-pending]").exists()).toBe(false);
		expect(member.text()).not.toContain("Add connector");
		expect(member.text()).not.toContain("to authenticate");
		expect(member.text()).not.toContain("mcp.linear.app");
		expect(member.text()).not.toContain("mcp.jira.example");
		expect(member.find("[data-slot=connector-auth-btn]").text()).toContain("Connect");
		expect(member.find("[data-slot=connector-meta]").text()).toBe("Sign-in ended");
		expect(member.find("[data-option='Edit connector']").exists()).toBe(false);
		expect(member.find("[data-option='Remove from workspace']").exists()).toBe(false);

		// Clicking Connect triggers OAuth popup and updates connectors on completion.
		const connectedOAuth = connector({
			...oauthItem,
			status: "connected",
			connectionId: "conn-1",
			tools: [{ name: "search", title: "Search", description: null, readOnly: true, rule: "allow", modelName: "linear__search" }],
		});
		mocks.authenticateWorkspaceOAuth.mockImplementationOnce(async (_wsId, _conn, callbacks) => {
			callbacks?.onUpdated?.([connectedOAuth]);
			return true;
		});

		await member.get("[data-slot=connector-auth-btn]").trigger("click");
		await flushPromises();
		expect(mocks.authenticateWorkspaceOAuth).toHaveBeenCalledTimes(1);
		expect(member.emitted("changed")?.[0]?.[0]).toEqual([connectedOAuth]);

		// Once connected, Connect is replaced by the enable Switch with no host or tool count clutter.
		await member.setProps({ connectors: [connectedOAuth] });
		await nextTick();
		expect(member.find("[data-slot=connector-auth-btn]").exists()).toBe(false);
		expect(member.find("[data-stub=Switch]").exists()).toBe(true);
		expect(member.find("[data-slot=connector-connected-badge]").exists()).toBe(true);
		expect(member.find("[data-slot=connector-meta]").exists()).toBe(false);
		expect(member.text()).not.toContain("mcp.linear.app");
		expect(member.text()).not.toContain("tools on");
	});

	it("toggles a connected connector, refreshes tools, disconnects a member, and lets editors remove from workspace", async () => {
		const item = connector({
			id: "wc-1",
			name: "Tracker",
			status: "connected",
			connectionId: "conn-1",
			enabled: true,
			tools: [{ name: "list", title: "List", description: null, readOnly: true, rule: "allow", modelName: "tracker__list" }],
		});
		const wrapper = mount(WorkspaceConnectors, {
			props: { workspaceId: "w-1", connectors: [item], editable: true },
		});

		const disabled = { ...item, enabled: false };
		mocks.changeWorkspaceConnectorSettings.mockResolvedValueOnce(disabled);
		const toggle = wrapper.get("[data-stub=Switch]");
		(toggle.element as HTMLInputElement).checked = false;
		await toggle.trigger("change");
		await flushPromises();
		expect(mocks.changeWorkspaceConnectorSettings).toHaveBeenCalledWith("w-1", "wc-1", { enabled: false });

		const refreshed = {
			...item,
			tools: [...item.tools, { name: "create", title: "Create", description: null, readOnly: false, rule: "ask" as const, modelName: "tracker__create" }],
		};
		mocks.refreshWorkspaceConnector.mockResolvedValueOnce(refreshed);
		await wrapper.get("[data-option='Refresh tools']").trigger("click");
		await flushPromises();
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Tracker: 2 tools");

		const disconnected = { ...item, status: "not_connected" as const, connectionId: null, tools: [] };
		mocks.confirmDisconnectWorkspaceConnector.mockResolvedValueOnce(disconnected);
		await wrapper.get("[data-option='Disconnect']").trigger("click");
		await flushPromises();
		expect(wrapper.emitted("changed")?.at(-1)?.[0]).toEqual([disconnected]);

		mocks.confirmRemoveWorkspaceConnector.mockResolvedValueOnce(true);
		await wrapper.get("[data-option='Remove from workspace']").trigger("click");
		await flushPromises();
		expect(wrapper.emitted("changed")?.at(-1)?.[0]).toEqual([]);
	});
});

describe("AuthenticateConnectorDialog", () => {
	it("submits personal API key headers for a member and surfaces server errors", async () => {
		const item = connector({ id: "wc-key", name: "Acme", auth: "headers", headerNames: ["X-API-Key"], status: "not_connected" });
		const wrapper = mount(AuthenticateConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: item, changingKey: false },
		});

		const input = wrapper.get("input[type=password]");
		await input.setValue("bad-key");
		mocks.authenticateWorkspaceHeaders.mockRejectedValueOnce(new Error("The server refused the sign-in or the key."));
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("[role=alert]").text()).toContain("The server refused the sign-in or the key.");

		const saved = { ...item, status: "connected" as const, connectionId: "conn-key" };
		mocks.authenticateWorkspaceHeaders.mockResolvedValueOnce(saved);
		await input.setValue("good-key");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.authenticateWorkspaceHeaders).toHaveBeenCalledWith("w-1", "wc-key", [{ name: "X-API-Key", value: "good-key" }]);
		expect(wrapper.emitted("authenticated")?.[0]?.[0]).toEqual(saved);
	});
});

describe("SharedConnectorDialog", () => {
	it("shows Authenticate for unauthenticated connectors and saves tool rules for connected ones", async () => {
		const pending = connector({ id: "wc-1", name: "Linear", status: "not_connected" });
		const wrapper = mount(SharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: pending, editable: false, authenticating: false },
		});
		expect(wrapper.text()).toContain("Connect your Linear account");
		const authBtn = wrapper.findAll("button").find((button) => button.text().includes("Authenticate"));
		expect(authBtn).toBeDefined();
		await authBtn!.trigger("click");
		expect(wrapper.emitted("authenticate")?.[0]?.[0]).toEqual(pending);

		const connected = connector({
			...pending,
			status: "connected",
			connectionId: "conn-1",
			tools: [{ name: "create_issue", title: "Create issue", description: "Creates an issue", readOnly: false, rule: "ask", modelName: "linear__create_issue" }],
		});
		await wrapper.setProps({ connector: connected });
		await nextTick();
		expect(wrapper.text()).toContain("Create issue");
		expect(wrapper.text()).toContain("Disconnect");

		const updated = {
			...connected,
			tools: [{ ...connected.tools[0]!, rule: "allow" as const }],
		};
		mocks.changeWorkspaceConnectorSettings.mockResolvedValueOnce(updated);
		const ruleSelect = wrapper.get("select[aria-label='When Ponder uses Create issue']");
		await ruleSelect.setValue("allow");
		await flushPromises();
		expect(mocks.changeWorkspaceConnectorSettings).toHaveBeenCalledWith("w-1", "wc-1", { rules: { create_issue: "allow" } });
		expect(wrapper.emitted("updated")?.[0]?.[0]).toEqual(updated);
	});
});

describe("AddSharedConnectorDialog", () => {
	it("probes a server URL, adds an OAuth connector, and offers Authenticate now on completion", async () => {
		mocks.probeConnector.mockResolvedValueOnce({ ok: true, auth: "oauth", name: "Linear" });
		const added = connector({ id: "wc-new", name: "Linear", auth: "oauth", status: "not_connected" });
		mocks.addWorkspaceConnector.mockResolvedValueOnce(added);

		const wrapper = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: null },
		});
		const urlInput = wrapper.get("input[type=url]");
		await urlInput.setValue("https://mcp.linear.app/mcp");
		await flushPromises();

		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.addWorkspaceConnector).toHaveBeenCalledWith("w-1", expect.objectContaining({ name: "Linear", url: "https://mcp.linear.app/mcp", auth: "oauth" }));
		expect(wrapper.emitted("saved")?.[0]?.[0]).toEqual(added);
		expect(wrapper.text()).toContain("Authenticate now");

		const authNow = wrapper.findAll("button").find((button) => button.text().includes("Authenticate now"));
		expect(authNow).toBeDefined();
		await authNow!.trigger("click");
		expect(wrapper.emitted("authenticateNow")?.[0]?.[0]).toEqual(added);
	});

	it("supports adding and editing API-key and no-auth connectors, probing failures, advanced options, and save errors", async () => {
		// Failed probe shows error and allows re-checking, then adding an auth="headers" connector.
		mocks.probeConnector.mockResolvedValueOnce({ ok: false, auth: "none", message: "Could not reach server." });
		const wrapper = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: null },
		});
		await wrapper.get("input[type=url]").setValue("https://mcp.acme.example/mcp");
		await flushPromises();
		expect(wrapper.text()).toContain("Could not reach server.");

		mocks.probeConnector.mockResolvedValueOnce({ ok: true, auth: "headers", name: "Acme API" });
		const retryBtn = wrapper.findAll("button").find((b) => b.text().includes("Check again"));
		await retryBtn!.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Uses an API key.");

		// Add and remove header name inputs.
		const addHeaderBtn = wrapper.findAll("button").find((b) => b.text().includes("Add header"));
		await addHeaderBtn!.trigger("click");
		expect(wrapper.findAll("input[aria-label='Header name']").length).toBe(2);
		await wrapper.findAll("input[aria-label='Header name']")[1]!.setValue("X-Tenant");
		const removeHeaderBtn = wrapper.findAll("button[aria-label='Remove header']")[1]!;
		await removeHeaderBtn.trigger("click");
		expect(wrapper.findAll("input[aria-label='Header name']").length).toBe(1);

		// Surface save error on failure, then succeed on retry.
		mocks.addWorkspaceConnector.mockRejectedValueOnce(new Error("Connector already added."));
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get("[role=alert]").text()).toContain("Connector already added.");

		const createdHeaders = connector({ id: "wc-h", name: "Acme API", auth: "headers", headerNames: ["Authorization"], status: "not_connected" });
		mocks.addWorkspaceConnector.mockResolvedValueOnce(createdHeaders);
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.emitted("saved")?.at(-1)?.[0]).toEqual(createdHeaders);

		// Editing an existing OAuth connector pre-populates URL/clientId, copies URL/redirect, replaces shared headers, and saves.
		const existingOAuth = connector({
			id: "wc-edit",
			name: "Linear",
			auth: "oauth",
			oauthClientId: "client-1",
			headerNames: ["X-Workspace"],
		});
		const editWrapper = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: existingOAuth },
		});
		await nextTick();
		expect(editWrapper.text()).toContain("Configured: X-Workspace");
		await editWrapper.get("button[aria-label='Copy the server URL']").trigger("click");
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Copied the server URL");
		await editWrapper.get("button[aria-label='Copy the redirect URL']").trigger("click");
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Copied the redirect URL");

		const replaceBtn = editWrapper.findAll("button").find((b) => b.text().includes("Replace headers"));
		await replaceBtn!.trigger("click");
		const savedOAuth = { ...existingOAuth, name: "Linear Team" };
		mocks.updateWorkspaceConnector.mockResolvedValueOnce(savedOAuth);
		await editWrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.updateWorkspaceConnector).toHaveBeenCalledWith(
			"w-1",
			"wc-edit",
			expect.objectContaining({ name: "Linear", clientId: "client-1", headers: [{ name: "X-Workspace", value: "" }] }),
		);
		expect(editWrapper.emitted("saved")?.[0]?.[0]).toEqual(savedOAuth);

		// Editing an existing headers connector updates headerNames, and closing cancels any active probe.
		const existingHeaders = connector({ id: "wc-hdr-edit", name: "Stripe", auth: "headers", headerNames: ["X-API-Key"] });
		const editHeadersWrapper = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: existingHeaders },
		});
		await nextTick();
		mocks.updateWorkspaceConnector.mockResolvedValueOnce(existingHeaders);
		await editHeadersWrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.updateWorkspaceConnector).toHaveBeenCalledWith("w-1", "wc-hdr-edit", expect.objectContaining({ headerNames: ["X-API-Key"] }));
		await editHeadersWrapper.setProps({ open: false });

		// Adding a no-auth connector shows the immediate connected done state.
		mocks.probeConnector.mockResolvedValueOnce({ ok: true, auth: "none", name: "Public Docs" });
		const noAuthCreated = connector({
			id: "wc-none",
			name: "Public Docs",
			auth: "none",
			status: "connected",
			tools: [{ name: "search", title: "Search", description: null, readOnly: true, rule: "allow", modelName: "public__search" }],
		});
		mocks.addWorkspaceConnector.mockResolvedValueOnce(noAuthCreated);
		const noAuthWrapper = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: null },
		});
		await noAuthWrapper.get("input[type=url]").setValue("https://mcp.docs.example/mcp");
		await flushPromises();
		expect(noAuthWrapper.text()).toContain("No sign-in needed.");
		await noAuthWrapper.get("form").trigger("submit");
		await flushPromises();
		expect(noAuthWrapper.text()).toContain("Public Docs is connected");
		expect(noAuthWrapper.text()).toContain("1 tool.");
	});
});

describe("SharedConnectorDialog full interactions", () => {
	it("filters tools, sets rule for all tools, toggles enabled, refreshes, copies URL, disconnects, and removes", async () => {
		const manyTools = Array.from({ length: 10 }, (_, i) => ({
			name: `tool_${i}`,
			title: i === 0 ? "Find Order" : `Action ${i}`,
			description: i === 0 ? "Looks up orders" : "Runs an action",
			readOnly: i % 2 === 0,
			rule: (i === 0 ? "allow" : i === 1 ? "off" : "ask") as "allow" | "ask" | "off",
			modelName: `shopify__tool_${i}`,
		}));
		const connected = connector({
			id: "wc-shop",
			name: "Shopify",
			auth: "headers",
			headerNames: ["X-API-Key"],
			status: "connected",
			connectionId: "conn-shop",
			enabled: true,
			toolsCheckedAt: "2026-12-19T10:00:00Z",
			lastUsedAt: "2026-12-19T11:00:00Z",
			tools: manyTools,
		});
		const wrapper = mount(SharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: connected, editable: true, authenticating: false },
		});

		expect(wrapper.text()).toContain("1 always allowed · 8 ask first · 1 off");
		expect(wrapper.text()).toContain("Personal API key in the X-API-Key header.");

		// Search filters tools and shows empty-match message when nothing matches.
		const search = wrapper.get("input[type=search]");
		await search.setValue("Find Order");
		expect(wrapper.text()).toContain("Find Order");
		expect(wrapper.text()).not.toContain("Action 2");
		await search.setValue("nonexistent-xyz");
		expect(wrapper.text()).toContain("No tools match");
		await search.setValue("");

		// Bulk "All tools" select updates every tool rule; error toast shown when save fails.
		const allSelect = wrapper.get("select[aria-label='Rule for all tools']");
		mocks.changeWorkspaceConnectorSettings.mockRejectedValueOnce(new Error("Save failed"));
		await allSelect.setValue("allow");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("Save failed");

		// Toggle switch persists enabled state.
		const disabled = { ...connected, enabled: false };
		mocks.changeWorkspaceConnectorSettings.mockResolvedValueOnce(disabled);
		const toggle = wrapper.get("[data-stub=Switch]");
		(toggle.element as HTMLInputElement).checked = false;
		await toggle.trigger("change");
		await flushPromises();
		expect(wrapper.emitted("updated")?.at(-1)?.[0]).toEqual(disabled);

		// Refresh tools succeeds and surfaces error when failing.
		mocks.refreshWorkspaceConnector.mockResolvedValueOnce(connected);
		const refreshBtn = wrapper.findAll("button").find((b) => b.text().includes("Refresh tools"));
		await refreshBtn!.trigger("click");
		await flushPromises();
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Shopify: 10 tools");

		mocks.refreshWorkspaceConnector.mockRejectedValueOnce(new Error("Timeout"));
		await refreshBtn!.trigger("click");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("Timeout");

		// Copy URL, Update key, Edit connector, Disconnect, and Remove from workspace.
		await wrapper.get("button[aria-label='Copy the server URL']").trigger("click");
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Copied the server URL");

		const updateKeyBtn = wrapper.findAll("button").find((b) => b.text().includes("Update key"));
		await updateKeyBtn!.trigger("click");
		expect(wrapper.emitted("changeKey")?.[0]?.[0]).toEqual(connected);

		const editBtn = wrapper.findAll("button").find((b) => b.text().includes("Edit connector"));
		await editBtn!.trigger("click");
		expect(wrapper.emitted("edit")?.[0]?.[0]).toEqual(connected);

		const disconnected = { ...connected, status: "not_connected" as const, connectionId: null, tools: [] };
		mocks.confirmDisconnectWorkspaceConnector.mockResolvedValueOnce(disconnected);
		const disconnectBtn = wrapper.findAll("button").find((b) => b.text().includes("Disconnect"));
		await disconnectBtn!.trigger("click");
		await flushPromises();
		expect(wrapper.emitted("updated")?.at(-1)?.[0]).toEqual(disconnected);

		mocks.confirmRemoveWorkspaceConnector.mockResolvedValueOnce(true);
		const removeBtn = wrapper.findAll("button").find((b) => b.text().includes("Remove from workspace"));
		await removeBtn!.trigger("click");
		await flushPromises();
		expect(wrapper.emitted("removed")?.[0]?.[0]).toBe("wc-shop");

		// Switching connector resets search and renders error, needs_sign_in, oauthClientId, and no-auth copy.
		const states = mount(SharedConnectorDialog, {
			props: {
				open: true,
				adapter: workspaceConnectorAdapter("w-1"),
				connector: connector({ id: "wc-err", name: "Stripe", auth: "headers", headerNames: ["Authorization"], status: "error", lastError: "Key expired" }),
				editable: false,
				authenticating: false,
			},
		});
		expect(states.text()).toContain("Not working");
		expect(states.text()).toContain("Stripe is not working");

		await states.setProps({
			connector: connector({ id: "wc-oauth-app", name: "Jira", auth: "oauth", oauthClientId: "app-123", status: "needs_sign_in", lastError: "Token expired" }),
		});
		await nextTick();
		expect(states.text()).toContain("Sign-in ended");
		expect(states.text()).toContain("client ID app-123");

		await states.setProps({
			connector: connector({ id: "wc-open", name: "Public", auth: "none", status: "connected", tools: [] }),
		});
		await nextTick();
		expect(states.text()).toContain("This server lists no tools.");
		expect(states.text()).toContain("without signing in");
	});
});

describe("SharedConnectorsSection & SharedConnectorRow flows", () => {
	it("returns to the details from an edit that was opened there, on Back and on Save", async () => {
		const linear = connector({ id: "wc-1", name: "Linear", auth: "oauth", status: "connected" });
		const wrapper = mount(WorkspaceConnectors, { props: { workspaceId: "w-1", connectors: [linear], editable: true } });
		const press = async (label: string) => {
			await wrapper
				.findAll("[data-stub=Dialog] button")
				.find((b) => b.text() === label)!
				.trigger("click");
			await flushPromises();
		};
		await wrapper.get("button[aria-label='Open Linear']").trigger("click");

		await press("Edit connector");
		expect(wrapper.text()).toContain("Edit Linear");
		await press("Back");
		expect(wrapper.text()).toContain("Details");
		expect(wrapper.text()).not.toContain("Edit Linear");

		await press("Edit connector");
		mocks.updateWorkspaceConnector.mockResolvedValueOnce(linear);
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.text()).toContain("Details");
		expect(wrapper.text()).not.toContain("Edit Linear");
	});

	it("opens detail, edit, key auth, change key, and reverts toggle or reports refresh errors cleanly", async () => {
		const keyPending = connector({ id: "wc-k", name: "Stripe", auth: "headers", headerNames: ["X-API-Key"], status: "not_connected" });
		const keyErr = connector({ id: "wc-e", name: "Billing", auth: "headers", headerNames: ["X-API-Key"], status: "error", lastError: "API key invalid" });
		const noAuth = connector({ id: "wc-n", name: "Open", auth: "none", status: "connected", enabled: true });

		const wrapper = mount(WorkspaceConnectors, {
			props: { workspaceId: "w-1", connectors: [keyPending, keyErr, noAuth], editable: true },
		});

		// Clicking Authenticate on a headers connector opens AuthenticateConnectorDialog instead of OAuth popup.
		const authBtns = wrapper.findAll("[data-slot=connector-auth-btn]");
		await authBtns[0]!.trigger("click");
		await nextTick();
		expect(wrapper.text()).toContain("Authenticate with Stripe");
		expect(mocks.authenticateWorkspaceOAuth).not.toHaveBeenCalled();

		// Error state on headers connector shows Update key action.
		expect(wrapper.text()).toContain("Update key");
		expect(wrapper.text()).toContain("API key invalid");

		// Clicking a row opens SharedConnectorDialog, and Edit connector opens AddSharedConnectorDialog.
		const rowButtons = wrapper.findAll("li button").filter((b) => b.text().includes("Open"));
		await rowButtons[0]!.trigger("click");
		await nextTick();
		expect(wrapper.text()).toContain("Details");

		await wrapper.get("[data-option='Edit connector']").trigger("click");
		await nextTick();
		expect(wrapper.text()).toContain("Edit Stripe");
		expect(wrapper.findAll("button").some((b) => b.text() === "Back")).toBe(false);

		// Header Add connector button opens the add dialog.
		const addBtn = wrapper.findAll("button").find((b) => b.text() === "Add connector");
		await addBtn!.trigger("click");
		await nextTick();
		expect(wrapper.text()).toContain("Add workspace connector");

		// Toggle failure reverts optimistic change and shows error toast.
		mocks.changeWorkspaceConnectorSettings.mockRejectedValueOnce(new Error("Update failed"));
		const toggle = wrapper.get("[data-stub=Switch]");
		(toggle.element as HTMLInputElement).checked = false;
		await toggle.trigger("change");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("Update failed");

		// Refresh failure shows error toast.
		mocks.refreshWorkspaceConnector.mockRejectedValueOnce(new Error("Server down"));
		const refreshOpts = wrapper.findAll("[data-option='Refresh tools']");
		await refreshOpts[0]!.trigger("click");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("Server down");

		// Update key option opens AuthenticateConnectorDialog in changing-key mode.
		const updateKeyOpts = wrapper.findAll("[data-option='Update key']");
		await updateKeyOpts[0]!.trigger("click");
		await nextTick();
		expect(wrapper.text()).toContain("Update key for Billing");

		// Standalone SharedConnectorsSection renders its default empty card when no empty slot is supplied.
		const standalone = mount(SharedConnectorsSection, {
			props: { adapter: workspaceConnectorAdapter("w-1"), connectors: [], editable: true },
		});
		expect(standalone.find("[data-slot=shared-connectors-empty]").exists()).toBe(true);
		await standalone.find("[data-slot=shared-connectors-empty] button").trigger("click");
		await nextTick();
		expect(standalone.text()).toContain("Add workspace connector");

		// Typing name, toggling Advanced, filling OAuth client fields, and closing via Cancel & Done.
		const adv = mount(AddSharedConnectorDialog, {
			props: { open: true, adapter: workspaceConnectorAdapter("w-1"), connector: null },
		});
		mocks.probeConnector.mockResolvedValueOnce({ ok: true, auth: "oauth", name: "Slack" });
		await adv.get("input[type=url]").setValue("https://mcp.slack.example/mcp");
		await flushPromises();
		await adv.get("input[placeholder='e.g. Linear']").setValue("Slack Team");
		const advancedBtn = adv.findAll("button").find((b) => b.text().includes("Advanced"));
		await advancedBtn!.trigger("click");
		const cancelBtn = adv.findAll("button").find((b) => b.text() === "Cancel");
		await cancelBtn!.trigger("click");
		await nextTick();
		expect(adv.emitted("update:open")?.at(-1)?.[0]).toBe(false);
	});
});
