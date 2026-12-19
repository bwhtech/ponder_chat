// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { WorkspaceConnectorView } from "../../shared/connectors";

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({ name, inheritAttrs: false, setup: (_, { slots }) => () => vue.h(tag, { "data-stub": name }, slots.default?.()) });
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, type: { type: String, default: "button" }, disabled: Boolean, loading: Boolean },
		emits: ["click"],
		setup: (props, { slots, emit, attrs }) => () =>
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
		setup: (props, { emit, attrs }) => () =>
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
		setup: (props, { slots }) => () =>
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
		setup: (props, { emit, attrs }) => () =>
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
		setup: (props, { emit, attrs }) => () =>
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
		setup: (props, { emit }) => () =>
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
		setup: (props, { slots }) => () =>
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
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => Option[], default: () => [] } },
		setup: (props, { slots }) => () =>
			vue.h("div", { "data-stub": "Dropdown" }, [
				slots.default?.(),
				...props.options.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
			]),
	});
	const Tooltip = vue.defineComponent({
		name: "Tooltip",
		setup: (_, { slots }) => () => vue.h("span", { "data-stub": "Tooltip" }, slots.default?.()),
	});
	const Password = vue.defineComponent({
		name: "Password",
		props: { modelValue: { type: String, default: "" } },
		emits: ["update:modelValue"],
		setup: (props, { emit, attrs }) => () =>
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
	authenticateWorkspaceOAuth: vi.fn<(workspaceId: string, connector: WorkspaceConnectorView, callbacks?: { onUpdated?: (fresh: WorkspaceConnectorView[]) => void }) => Promise<boolean>>(),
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
		expect(member.find("[data-slot=connector-auth-btn]").text()).toContain("Authenticate");
		expect(member.find("[data-slot=connector-meta]").text()).toBe("Sign-in ended");
		expect(member.find("[data-option='Edit connector']").exists()).toBe(false);
		expect(member.find("[data-option='Remove from workspace']").exists()).toBe(false);

		// Clicking Authenticate triggers OAuth popup and updates connectors on completion.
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

		// Once connected, Authenticate is replaced by the enable Switch with no host or tool count clutter.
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

		const refreshed = { ...item, tools: [...item.tools, { name: "create", title: "Create", description: null, readOnly: false, rule: "ask" as const, modelName: "tracker__create" }] };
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
		expect(mocks.addWorkspaceConnector).toHaveBeenCalledWith(
			"w-1",
			expect.objectContaining({ name: "Linear", url: "https://mcp.linear.app/mcp", auth: "oauth" }),
		);
		expect(wrapper.emitted("saved")?.[0]?.[0]).toEqual(added);
		expect(wrapper.text()).toContain("Authenticate now");

		const authNow = wrapper.findAll("button").find((button) => button.text().includes("Authenticate now"));
		expect(authNow).toBeDefined();
		await authNow!.trigger("click");
		expect(wrapper.emitted("authenticateNow")?.[0]?.[0]).toEqual(added);
	});
});
