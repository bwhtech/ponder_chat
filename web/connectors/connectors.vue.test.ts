// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reactive, ref, type Slots, type VNode } from "vue";
import { settings } from "../settings/state";
import { toast } from "../toasts";
import { confirmRemove, signInAgain } from "./actions";
import AddConnectorDialog from "./AddConnectorDialog.vue";
import {
	addConnector,
	changeConnector,
	connectors,
	connectorsError,
	loadConnectors,
	probeServer,
	refreshConnector,
	type Connector,
	type ConnectorTool,
	type Header,
	type Probe,
	type SignInMessage,
} from "./api";
import ConnectorPage from "./ConnectorPage.vue";
import ConnectorRow from "./ConnectorRow.vue";
import ConnectorsPanel from "./ConnectorsPanel.vue";
import HeadersInput from "./HeadersInput.vue";
import { goToSignIn, openSignInWindow, waitForSignIn, type SignInEnd } from "./sign-in";
import ToolRuleRow from "./ToolRuleRow.vue";

/**
 * The connector components with frappe-ui's primitives as plain elements: a field is an
 * <input> whose value is the JSON of its model (set it with `setField`), a Button is a
 * <button>, an Alert's actions and a Dropdown's options are buttons, and a Dialog shows its
 * content only while open. The API, the actions and the toasts are mocks.
 */
const debounced = vi.hoisted(() => ({ pending: undefined as (() => void) | undefined }));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	type Fn = (...args: unknown[]) => unknown;
	const isFn = (value: unknown): value is Fn => typeof value === "function";
	const call = (fn: unknown, ...args: unknown[]) => (isFn(fn) ? fn(...args) : undefined);
	const labelOf = (attrs: Record<string, unknown>) => String(attrs.label ?? attrs["aria-label"] ?? attrs.placeholder ?? attrs.title ?? attrs.icon ?? "");
	const isOn = (value: unknown) => value === true || value === "";
	const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
	const actionButton = (value: unknown, slot: string) =>
		typeof value === "object" && value !== null && "label" in value && "onClick" in value
			? h("button", { type: "button", "data-action": slot, onClick: () => call(value.onClick) }, String(value.label))
			: null;
	const allSlots = (slots: Slots): VNode[] => Object.values(slots).flatMap((slot) => (slot ? slot() : []));

	const plain = (name: string, tag = "div") =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () => h(tag, { "data-stub": name, "data-label": labelOf(attrs) }, allSlots(slots));
			},
		});
	const field = (name: string) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h("span", { "data-stub": name, "data-label": labelOf(attrs) }, [
						h("input", {
							value: JSON.stringify(attrs.modelValue ?? null),
							disabled: isOn(attrs.disabled),
							onInput: (event: Event) => {
								if (!(event.target instanceof HTMLInputElement)) return;
								const value: unknown = JSON.parse(event.target.value);
								call(attrs["onUpdate:modelValue"], value);
								call(attrs.onInput, event);
							},
						}),
						...allSlots(slots),
					]);
			},
		});
	return {
		Avatar: plain("Avatar", "span"),
		Badge: plain("Badge", "span"),
		LoadingIndicator: plain("LoadingIndicator", "span"),
		ScrollArea: plain("ScrollArea"),
		Skeleton: plain("Skeleton"),
		Password: field("Password"),
		Select: field("Select"),
		Switch: field("Switch"),
		TextInput: field("TextInput"),
		Button: defineComponent({
			name: "Button",
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h(
						"button",
						{
							type: attrs.type === "submit" ? "submit" : "button",
							"data-stub": "Button",
							"data-label": labelOf(attrs),
							"data-loading": String(isOn(attrs.loading)),
							disabled: isOn(attrs.disabled),
							onClick: (event: Event) => call(attrs.onClick, event),
						},
						[typeof attrs.label === "string" ? attrs.label : "", ...allSlots(slots)],
					);
			},
		}),
		Alert: defineComponent({
			name: "Alert",
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () =>
					h("div", { "data-stub": "Alert", "data-label": labelOf(attrs) }, [
						h("p", String(attrs.title ?? "")),
						h("p", { "data-slot": "description" }, String(attrs.description ?? "")),
						actionButton(attrs["primary-action"], "primary"),
						actionButton(attrs["secondary-action"], "secondary"),
					]);
			},
		}),
		Dialog: defineComponent({
			name: "Dialog",
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h("div", { "data-stub": "Dialog", "data-title": String(attrs.title ?? ""), "data-open": String(isOn(attrs.open)) }, [
						h("button", { type: "button", "data-dialog-close": "", onClick: () => call(attrs["onUpdate:open"], false) }),
						...(isOn(attrs.open) ? allSlots(slots) : []),
					]);
			},
		}),
		Dropdown: defineComponent({
			name: "Dropdown",
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h("div", { "data-stub": "Dropdown" }, [
						...allSlots(slots),
						...list(attrs.options).map((option) =>
							typeof option === "object" && option !== null && "label" in option && "onClick" in option
								? h("button", { type: "button", "data-option": String(option.label), onClick: () => call(option.onClick) }, String(option.label))
								: null,
						),
					]);
			},
		}),
		debounce: <A extends unknown[]>(fn: (...args: A) => unknown) => {
			const run = (...args: A) => {
				debounced.pending = () => void fn(...args);
			};
			run.cancel = () => {
				debounced.pending = undefined;
			};
			return run;
		},
	};
});

vi.mock("../toasts", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("./actions", () => ({ confirmRemove: vi.fn(), signInAgain: vi.fn() }));
vi.mock("./sign-in", () => ({ openSignInWindow: vi.fn(), goToSignIn: vi.fn(), waitForSignIn: vi.fn() }));
vi.mock("./api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./api")>();
	return { ...actual, changeConnector: vi.fn(), refreshConnector: vi.fn(), probeServer: vi.fn(), addConnector: vi.fn(), loadConnectors: vi.fn() };
});

let idCount = 0;
function makeTool(over: Partial<ConnectorTool> = {}): ConnectorTool {
	return { name: "create_issue", title: null, description: "Creates an issue.", readOnly: false, rule: "ask", modelName: "linear__create_issue", ...over };
}
function makeConnector(over: Partial<Connector> = {}): Connector {
	idCount++;
	return {
		id: `c${idCount}`,
		name: "Linear",
		url: "https://mcp.linear.app/mcp",
		host: "mcp.linear.app",
		icon: null,
		transport: "http",
		auth: "oauth",
		status: "connected",
		enabled: true,
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		createdAt: "2026-12-01T10:00:00.000Z",
		tools: [makeTool(), makeTool({ name: "list_issues", title: "List issues", readOnly: true, rule: "allow", modelName: "linear__list_issues" })],
		skills: [],
		...over,
	};
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

type Wrapper = VueWrapper | ReturnType<VueWrapper["find"]>;
const button = (wrapper: Wrapper, label: string) => wrapper.find(`[data-stub="Button"][data-label="${label}"]`);
const fieldInput = (wrapper: Wrapper, stub: string, label: string) => wrapper.find<HTMLInputElement>(`[data-stub="${stub}"][data-label="${label}"] > input`);
async function setField(wrapper: Wrapper, stub: string, label: string, value: unknown) {
	const input = fieldInput(wrapper, stub, label);
	input.element.value = JSON.stringify(value);
	await input.trigger("input");
	await flushPromises();
}
const fieldValue = (wrapper: Wrapper, stub: string, label: string): unknown => JSON.parse(fieldInput(wrapper, stub, label).element.value);
async function click(wrapper: Wrapper, selector: string) {
	await wrapper.find(selector).trigger("click");
	await flushPromises();
}

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(loadConnectors).mockResolvedValue(undefined);
	Object.assign(settings, { open: true, tab: "connectors", connector: null, schedule: null });
	connectors.value = undefined;
	connectorsError.value = "";
	debounced.pending = undefined;
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("ConnectorPage", () => {
	const mountPage = (connector: Connector) => mount(ConnectorPage, { props: { connector } });

	it("shows the connector's details and goes back to the list", async () => {
		const connector = makeConnector({ serverName: "Linear MCP", toolsCheckedAt: "2026-12-05T10:00:00.000Z", lastUsedAt: "2026-12-05T11:00:00.000Z" });
		settings.connector = connector.id;
		const wrapper = mountPage(connector);
		expect(wrapper.find("h2").text()).toBe("Linear");
		expect(wrapper.text()).toContain("mcp.linear.app · Signed in · Tools checked");
		expect(wrapper.text()).toContain("1 always allowed · 1 ask first · 0 off");
		expect(wrapper.text()).toContain("Linear MCP");
		expect(wrapper.text()).toContain("OAuth. Ponder registered itself with Linear.");
		expect(wrapper.text()).not.toContain("Never");
		expect(wrapper.find('[data-stub="Alert"]').exists()).toBe(false);
		expect(fieldInput(wrapper, "TextInput", "Search tools").exists()).toBe(false);
		await click(wrapper, '[data-stub="Button"][data-label="Connectors"]');
		expect(settings.connector).toBeNull();
	});

	it("says how each kind of connector signs in, and when it was never checked or used", () => {
		const none = mountPage(makeConnector({ auth: "none", tools: [] }));
		expect(none.text()).toContain("Connected · Tools never checked");
		expect(none.text()).toContain("None. Anyone with the address can use this server.");
		expect(none.text()).toContain("Never");
		expect(none.text()).toContain("This server lists no tools.");
		expect(none.find('[data-stub="Select"][data-label="Rule for all tools"]').exists()).toBe(false);
		expect(button(none, "Sign in again").exists()).toBe(false);
		expect(button(none, "Change API key").exists()).toBe(false);

		const headers = mountPage(makeConnector({ auth: "headers", headerNames: ["Authorization", "X-Team"] }));
		expect(headers.text()).toContain("An API key in the Authorization, X-Team header.");
		expect(button(headers, "Change API key").exists()).toBe(true);

		const ownApp = mountPage(makeConnector({ oauthClientId: "client-1" }));
		expect(ownApp.text()).toContain("OAuth, with your own app (client ID client-1).");
	});

	it("asks for a new sign-in when the sign-in ended", async () => {
		const connector = makeConnector({ status: "needs_sign_in" });
		const wrapper = mountPage(connector);
		expect(wrapper.text()).toContain("Sign-in ended");
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Linear ended the sign-in.");
		expect(fieldInput(wrapper, "Switch", "Use in chats").element.disabled).toBe(true);
		await click(wrapper, '[data-action="primary"]');
		expect(signInAgain).toHaveBeenCalledWith(connector);
		await click(wrapper, '[data-stub="Button"][data-label="Sign in again"]');
		expect(signInAgain).toHaveBeenCalledTimes(2);

		const withError = mountPage(makeConnector({ status: "needs_sign_in", lastError: "Token revoked." }));
		expect(withError.find('[data-stub="Alert"]').text()).toContain("Token revoked.");
	});

	it("offers Try again for a broken OAuth connector, and a new key for one with headers", async () => {
		const oauth = makeConnector({ status: "error", lastError: "500 from the server" });
		vi.mocked(refreshConnector).mockResolvedValueOnce(oauth);
		const wrapper = mountPage(oauth);
		expect(wrapper.text()).toContain("Not working");
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Linear is not working500 from the server");
		await click(wrapper, '[data-action="primary"]');
		expect(refreshConnector).toHaveBeenCalledWith(oauth.id);

		const keyed = mountPage(makeConnector({ status: "error", auth: "headers", headerNames: ["X-Key"] }));
		expect(keyed.find('[data-stub="Alert"] [data-slot="description"]').text()).toBe("");
		await click(keyed, '[data-action="primary"]');
		expect(keyed.find('[data-stub="Dialog"]').attributes("data-open")).toBe("true");
		expect(fieldInput(keyed, "TextInput", "Header").element.value).toBe(JSON.stringify("X-Key"));
	});

	it("turns the connector on and off, and says when that was not saved", async () => {
		const connector = makeConnector();
		const wrapper = mountPage(connector);
		vi.mocked(changeConnector).mockResolvedValueOnce(connector);
		await setField(wrapper, "Switch", "Use in chats", false);
		expect(changeConnector).toHaveBeenCalledWith(connector.id, { enabled: false });
		expect(toast.error).not.toHaveBeenCalled();

		vi.mocked(changeConnector).mockRejectedValueOnce(new Error("Offline"));
		await setField(wrapper, "Switch", "Use in chats", true);
		expect(toast.error).toHaveBeenLastCalledWith("Offline");

		vi.mocked(changeConnector).mockRejectedValueOnce("nope");
		await setField(wrapper, "Switch", "Use in chats", true);
		expect(toast.error).toHaveBeenLastCalledWith("Not saved.");
	});

	it("sets one rule for every tool, and shows Mixed when the rules differ", async () => {
		const mixed = makeConnector();
		const wrapper = mountPage(mixed);
		expect(fieldValue(wrapper, "Select", "Rule for all tools")).toBeNull();
		vi.mocked(changeConnector).mockResolvedValueOnce(mixed);
		await setField(wrapper, "Select", "Rule for all tools", "off");
		expect(changeConnector).toHaveBeenCalledWith(mixed.id, { rules: { create_issue: "off", list_issues: "off" } });
		await setField(wrapper, "Select", "Rule for all tools", null);
		expect(changeConnector).toHaveBeenCalledTimes(1);

		const same = mountPage(makeConnector({ tools: [makeTool({ rule: "allow" }), makeTool({ name: "b", rule: "allow" })] }));
		expect(fieldValue(same, "Select", "Rule for all tools")).toBe("allow");
	});

	it("refreshes the tools, and says why when it could not", async () => {
		const connector = makeConnector();
		const wrapper = mountPage(connector);
		const answer = deferred<Connector>();
		vi.mocked(refreshConnector).mockReturnValueOnce(answer.promise);
		await click(wrapper, '[data-stub="Button"][data-label="Refresh tools"]');
		expect(button(wrapper, "Refresh tools").attributes("data-loading")).toBe("true");
		answer.resolve(makeConnector({ name: "Linear", tools: [makeTool()] }));
		await flushPromises();
		expect(toast.success).toHaveBeenCalledWith("Linear: 1 tools");
		expect(button(wrapper, "Refresh tools").attributes("data-loading")).toBe("false");

		vi.mocked(refreshConnector).mockRejectedValueOnce(new Error("Timed out"));
		await click(wrapper, '[data-stub="Button"][data-label="Refresh tools"]');
		expect(toast.error).toHaveBeenLastCalledWith("Timed out");

		vi.mocked(refreshConnector).mockRejectedValueOnce(42);
		await click(wrapper, '[data-stub="Button"][data-label="Refresh tools"]');
		expect(toast.error).toHaveBeenLastCalledWith("Could not list the tools.");
	});

	it("goes back to the list only once the connector is removed", async () => {
		const connector = makeConnector();
		settings.connector = connector.id;
		const wrapper = mountPage(connector);
		vi.mocked(confirmRemove).mockResolvedValueOnce(false);
		await click(wrapper, '[data-stub="Button"][data-label="Remove"]');
		expect(confirmRemove).toHaveBeenCalledWith(connector);
		expect(settings.connector).toBe(connector.id);

		vi.mocked(confirmRemove).mockResolvedValueOnce(true);
		await click(wrapper, '[data-stub="Button"][data-label="Remove"]');
		expect(settings.connector).toBeNull();
	});

	it("searches the tools of a server with many", async () => {
		const tools = Array.from({ length: 9 }, (_, index) =>
			makeTool({ name: `tool_${index}`, title: index === 3 ? "Find invoice" : null, description: index === 5 ? "Lists payments" : null }),
		);
		const wrapper = mountPage(makeConnector({ tools }));
		expect(wrapper.findAllComponents(ToolRuleRow)).toHaveLength(9);
		expect(wrapper.find('[data-stub="TextInput"][data-label="Search tools"] .lucide-search').exists()).toBe(true);

		await setField(wrapper, "TextInput", "Search tools", "  INVOICE ");
		expect(wrapper.findAllComponents(ToolRuleRow)).toHaveLength(1);
		await setField(wrapper, "TextInput", "Search tools", "payments");
		expect(wrapper.findAllComponents(ToolRuleRow)).toHaveLength(1);
		await setField(wrapper, "TextInput", "Search tools", "zzz");
		expect(wrapper.findAllComponents(ToolRuleRow)).toHaveLength(0);
		expect(wrapper.text()).toContain("No tools match “zzz”.");
		await setField(wrapper, "TextInput", "Search tools", "   ");
		expect(wrapper.findAllComponents(ToolRuleRow)).toHaveLength(9);
	});

	it("saves a new API key once the server accepts it", async () => {
		const connector = makeConnector({ auth: "headers", headerNames: [] });
		const wrapper = mountPage(connector);
		await click(wrapper, '[data-stub="Button"][data-label="Change API key"]');
		const dialog = wrapper.find('[data-stub="Dialog"]');
		expect(dialog.attributes("data-title")).toBe("New API key for Linear");
		expect(fieldInput(dialog, "TextInput", "Header").element.disabled).toBe(true);
		expect(button(dialog, "Save").attributes("disabled")).toBeDefined();

		wrapper.findComponent(HeadersInput).vm.$emit("update:modelValue", [{ name: "Authorization", value: "" }]);
		await flushPromises();
		await setField(dialog, "Password", "Value of Authorization", "sk-new");
		expect(button(wrapper.find('[data-stub="Dialog"]'), "Save").attributes("disabled")).toBeUndefined();
		vi.mocked(changeConnector).mockResolvedValueOnce(connector);
		await click(wrapper, '[data-stub="Dialog"] [data-stub="Button"][data-label="Save"]');
		expect(changeConnector).toHaveBeenCalledWith(connector.id, { headers: [{ name: "Authorization", value: "sk-new" }] });
		expect(toast.success).toHaveBeenCalledWith("Saved. Linear accepted the key.");
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-open")).toBe("false");
	});

	it("keeps the key dialog open when the key is refused, and Cancel closes it", async () => {
		const connector = makeConnector({ auth: "headers", headerNames: ["X-Key"] });
		const wrapper = mountPage(connector);
		await click(wrapper, '[data-stub="Button"][data-label="Change API key"]');
		await setField(wrapper, "Password", "Value of X-Key", "bad");
		vi.mocked(changeConnector).mockRejectedValueOnce(new Error("401 Unauthorized"));
		await click(wrapper, '[data-stub="Dialog"] [data-stub="Button"][data-label="Save"]');
		expect(toast.error).toHaveBeenLastCalledWith("401 Unauthorized");
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-open")).toBe("true");
		expect(button(wrapper.find('[data-stub="Dialog"]'), "Save").attributes("data-loading")).toBe("false");

		vi.mocked(changeConnector).mockRejectedValueOnce(null);
		await click(wrapper, '[data-stub="Dialog"] [data-stub="Button"][data-label="Save"]');
		expect(toast.error).toHaveBeenLastCalledWith("The key was not saved.");

		await click(wrapper, '[data-stub="Dialog"] [data-stub="Button"][data-label="Cancel"]');
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-open")).toBe("false");
	});

	it("does not close a newer key dialog when an older save ends", async () => {
		const connector = makeConnector({ auth: "headers", headerNames: ["X-Key"] });
		const wrapper = mountPage(connector);
		await click(wrapper, '[data-stub="Button"][data-label="Change API key"]');
		await setField(wrapper, "Password", "Value of X-Key", "old");
		const first = deferred<Connector>();
		vi.mocked(changeConnector).mockReturnValueOnce(first.promise);
		await click(wrapper, '[data-stub="Dialog"] [data-stub="Button"][data-label="Save"]');
		expect(button(wrapper.find('[data-stub="Dialog"]'), "Save").attributes("data-loading")).toBe("true");

		await click(wrapper, "[data-dialog-close]");
		await click(wrapper, '[data-stub="Button"][data-label="Change API key"]');
		expect(button(wrapper.find('[data-stub="Dialog"]'), "Save").attributes("data-loading")).toBe("false");
		first.resolve(connector);
		await flushPromises();
		expect(toast.success).toHaveBeenCalledWith("Saved. Linear accepted the key.");
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-open")).toBe("true");
	});

	it("copies the server URL", async () => {
		const connector = makeConnector();
		const wrapper = mountPage(connector);
		await click(wrapper, '[data-stub="Button"][data-label="Copy the server URL"]');
		expect(writeText).toHaveBeenCalledWith(connector.url);
		expect(toast.success).toHaveBeenCalledWith("Copied the server URL");
	});

	it("shows a read-only skills list when the server exposes MCP skills", async () => {
		const plain = mountPage(makeConnector({ skills: [] }));
		expect(plain.text()).not.toContain("Skills");

		const withSkills = mountPage(
			makeConnector({
				name: "Sketch",
				skills: [
					{ name: "brief", description: "Ask clarifying questions first.", uri: "skill://brief/SKILL.md", files: [], modelName: "sketch/brief" },
					{
						name: "design-tokens",
						description: "frappe-ui design rules.",
						uri: "skill://design-tokens/SKILL.md",
						files: ["references/lists.md", "references/tokens.md"],
						modelName: "sketch/design-tokens",
					},
				],
			}),
		);
		expect(withSkills.text()).toContain("Skills");
		expect(withSkills.text()).toContain("Guidance Ponder loads automatically when a chat needs it.");
		expect(withSkills.text()).toContain("Brief");
		expect(withSkills.text()).toContain("Ask clarifying questions first.");
		expect(withSkills.text()).toContain("Design tokens");
		expect(withSkills.find('[data-stub="Badge"][data-label="2 files"]').exists()).toBe(true);

		// Only rows with supporting files (or clamped text) render an expandable disclosure button.
		const disclosures = withSkills.findAll('[aria-labelledby="connector-skills-heading"] button[aria-expanded]');
		expect(disclosures).toHaveLength(1);
		expect(disclosures[0]!.attributes("aria-expanded")).toBe("false");
		await disclosures[0]!.trigger("click");
		expect(disclosures[0]!.attributes("aria-expanded")).toBe("true");
		expect(withSkills.text()).toContain("design-tokens");
		expect(withSkills.text()).toContain("references/lists.md");
		expect(withSkills.text()).toContain("references/tokens.md");

		vi.mocked(refreshConnector).mockResolvedValueOnce(
			makeConnector({
				name: "Sketch",
				tools: [makeTool()],
				skills: [{ name: "brief", description: "Ask clarifying questions first.", uri: "skill://brief/SKILL.md", files: [], modelName: "sketch/brief" }],
			}),
		);
		await click(withSkills, '[data-stub="Button"][data-label="Refresh tools"]');
		expect(toast.success).toHaveBeenCalledWith("Sketch: 1 tools, 1 skill");

		// Inactive/disconnected state subtitles + search with > 8 skills.
		const paused = mountPage(
			makeConnector({
				enabled: false,
				skills: [{ name: "brief", description: "Ask clarifying questions first.", uri: "skill://brief/SKILL.md", files: [], modelName: "sketch/brief" }],
			}),
		);
		expect(paused.text()).toContain("Paused while this connector is off.");

		const disconnected = mountPage(
			makeConnector({
				status: "error",
				skills: [{ name: "brief", description: "Ask clarifying questions first.", uri: "skill://brief/SKILL.md", files: [], modelName: "sketch/brief" }],
			}),
		);
		expect(disconnected.text()).toContain("May be out of date until reconnected.");

		const many = mountPage(
			makeConnector({
				skills: Array.from({ length: 9 }, (_, index) => ({
					name: index === 4 ? "financial-reporting" : `skill-${index}`,
					description: index === 4 ? "Build P&L reports." : `Skill ${index}.`,
					uri: `skill://app/skill-${index}/SKILL.md`,
					files: index === 4 ? ["references/gl.md"] : [],
					modelName: `linear/skill-${index}`,
				})),
			}),
		);
		expect(fieldInput(many, "TextInput", "Search skills").exists()).toBe(true);
		await setField(many, "TextInput", "Search skills", "financial");
		expect(many.text()).toContain("1 of 9");
		expect(many.text()).toContain("Financial reporting");
		await setField(many, "TextInput", "Search skills", "zzz");
		expect(many.text()).toContain("No skills match “zzz”.");
		await click(many, '[data-stub="Button"][data-label="Clear search"]');
		expect(many.text()).toContain("Financial reporting");
	});
});

describe("ConnectorRow", () => {
	const mountRow = (connector: Connector) => mount(ConnectorRow, { props: { connector } });

	it("says how many tools are on, and opens the connector", async () => {
		const connector = makeConnector({ tools: [makeTool(), makeTool({ name: "x", rule: "off" })] });
		const wrapper = mountRow(connector);
		expect(wrapper.text()).toContain("mcp.linear.app · 1 of 2 tools on");
		await click(wrapper, '[aria-label="Open Linear"]');
		expect(settings.connector).toBe(connector.id);
	});

	it("says when the connector is off, broken or signed out", async () => {
		expect(mountRow(makeConnector({ enabled: false })).text()).toContain("Off · mcp.linear.app");
		expect(mountRow(makeConnector({ status: "error" })).text()).toContain("Not working · mcp.linear.app");

		const broken = makeConnector({ status: "error", lastError: "Bad gateway" });
		const brokenRow = mountRow(broken);
		expect(brokenRow.find(".text-ink-red-6").text()).toBe("Bad gateway · mcp.linear.app");
		await click(brokenRow, '[data-stub="Button"][data-label="Fix"]');
		expect(settings.connector).toBe(broken.id);

		const signedOut = makeConnector({ status: "needs_sign_in" });
		const signedOutRow = mountRow(signedOut);
		expect(signedOutRow.find(".text-ink-amber-6").text()).toBe("Sign-in ended · mcp.linear.app");
		await click(signedOutRow, '[data-stub="Button"][data-label="Sign in again"]');
		expect(signInAgain).toHaveBeenCalledWith(signedOut);
	});

	it("turns the connector on and off from its switch", async () => {
		const connector = makeConnector();
		const wrapper = mountRow(connector);
		vi.mocked(changeConnector).mockResolvedValueOnce(connector);
		await setField(wrapper, "Switch", "Use Linear in chats", false);
		expect(changeConnector).toHaveBeenCalledWith(connector.id, { enabled: false });

		vi.mocked(changeConnector).mockRejectedValueOnce(new Error("Server down"));
		await setField(wrapper, "Switch", "Use Linear in chats", false);
		expect(toast.error).toHaveBeenLastCalledWith("Server down");

		vi.mocked(changeConnector).mockRejectedValueOnce({});
		await setField(wrapper, "Switch", "Use Linear in chats", false);
		expect(toast.error).toHaveBeenLastCalledWith("Not saved.");
	});

	it("opens, refreshes, signs in again and removes from its menu", async () => {
		const connector = makeConnector();
		const wrapper = mountRow(connector);
		expect(wrapper.findAll("[data-option]").map((option) => option.text())).toEqual(["Open", "Refresh tools", "Sign in again", "Remove"]);

		await click(wrapper, '[data-option="Open"]');
		expect(settings.connector).toBe(connector.id);

		vi.mocked(refreshConnector).mockResolvedValueOnce(makeConnector({ name: "Linear", tools: [] }));
		await click(wrapper, '[data-option="Refresh tools"]');
		expect(toast.success).toHaveBeenCalledWith("Linear: 0 tools");
		vi.mocked(refreshConnector).mockRejectedValueOnce(new Error("No answer"));
		await click(wrapper, '[data-option="Refresh tools"]');
		expect(toast.error).toHaveBeenLastCalledWith("No answer");
		vi.mocked(refreshConnector).mockRejectedValueOnce(undefined);
		await click(wrapper, '[data-option="Refresh tools"]');
		expect(toast.error).toHaveBeenLastCalledWith("Could not list the tools.");

		await click(wrapper, '[data-option="Sign in again"]');
		expect(signInAgain).toHaveBeenCalledWith(connector);
		vi.mocked(confirmRemove).mockResolvedValueOnce(true);
		await click(wrapper, '[data-option="Remove"]');
		expect(confirmRemove).toHaveBeenCalledWith(connector);

		const keyed = mountRow(makeConnector({ auth: "headers" }));
		expect(keyed.findAll("[data-option]").map((option) => option.text())).toEqual(["Open", "Refresh tools", "Remove"]);
	});
});

describe("ToolRuleRow", () => {
	const mountRow = (connector: Connector, tool: ConnectorTool) => mount(ToolRuleRow, { props: { connector, tool } });

	it("shows the tool's title, read-only badge and description", () => {
		const connector = makeConnector();
		const wrapper = mountRow(connector, makeTool({ title: "Find issues", readOnly: true, rule: "off" }));
		expect(wrapper.text()).toContain("Find issues");
		expect(wrapper.find('[data-stub="Badge"]').attributes("data-label")).toBe("Read-only");
		expect(wrapper.find(".text-ink-gray-5").attributes("title")).toBe("Find issues (create_issue)");
		expect(wrapper.find("p").text()).toBe("Creates an issue.");

		const bare = mountRow(connector, makeTool({ description: null }));
		expect(bare.text()).toContain("Create issue");
		expect(bare.find('[data-stub="Badge"]').exists()).toBe(false);
		expect(bare.find("p").exists()).toBe(false);
	});

	it("shows a new rule at once and keeps it once saved", async () => {
		const connector = makeConnector();
		const tool = reactive(makeTool({ rule: "ask" }));
		const wrapper = mountRow(connector, tool);
		vi.mocked(changeConnector).mockResolvedValueOnce(connector);
		await setField(wrapper, "Select", "When Ponder uses Create issue", "allow");
		expect(changeConnector).toHaveBeenCalledWith(connector.id, { rules: { create_issue: "allow" } });
		expect(tool.rule).toBe("allow");
		expect(fieldValue(wrapper, "Select", "When Ponder uses Create issue")).toBe("allow");
	});

	it("goes back to the saved rule when the newest change fails", async () => {
		const connector = makeConnector();
		const tool = reactive(makeTool({ rule: "ask" }));
		const wrapper = mountRow(connector, tool);
		vi.mocked(changeConnector).mockRejectedValueOnce(new Error("Rule not saved"));
		await setField(wrapper, "Select", "When Ponder uses Create issue", "off");
		expect(tool.rule).toBe("ask");
		expect(toast.error).toHaveBeenLastCalledWith("Rule not saved");
	});

	it("keeps the person's latest choice when an older change fails, and goes back to an older saved one when the newest fails", async () => {
		const connector = makeConnector();
		const tool = reactive(makeTool({ rule: "ask" }));
		const wrapper = mountRow(connector, tool);
		const first = deferred<Connector>();
		const second = deferred<Connector>();
		vi.mocked(changeConnector).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		await setField(wrapper, "Select", "When Ponder uses Create issue", "allow");
		await setField(wrapper, "Select", "When Ponder uses Create issue", "off");
		expect(tool.rule).toBe("off");

		// The older change fails: the newer one is still on its way, so the rule stays.
		first.reject("lost");
		await flushPromises();
		expect(tool.rule).toBe("off");
		expect(toast.error).toHaveBeenLastCalledWith("The rule was not saved.");

		// The newest change fails too: the rule goes back to what the server had.
		second.reject(new Error("Down"));
		await flushPromises();
		expect(tool.rule).toBe("ask");

		// Older saved, newest failed: back to the older saved rule.
		const third = deferred<Connector>();
		const fourth = deferred<Connector>();
		vi.mocked(changeConnector).mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise);
		await setField(wrapper, "Select", "When Ponder uses Create issue", "allow");
		await setField(wrapper, "Select", "When Ponder uses Create issue", "off");
		third.resolve(connector);
		await flushPromises();
		fourth.reject(new Error("Down"));
		await flushPromises();
		expect(tool.rule).toBe("allow");
	});
});

describe("HeadersInput", () => {
	it("adds and removes header rows", async () => {
		// The parent's rows are deep reactive, as a ref's are, so a typed header name shows at once.
		const rows = ref<Header[]>([]);
		const wrapper = mount(HeadersInput, {
			props: {
				modelValue: rows.value,
				"onUpdate:modelValue": (next: Header[]) => {
					rows.value = next;
					void wrapper.setProps({ modelValue: rows.value });
				},
			},
		});
		expect(wrapper.text()).not.toContain("Header");
		await click(wrapper, '[data-stub="Button"][data-label="Add header"]');
		await click(wrapper, '[data-stub="Button"][data-label="Add header"]');
		expect(wrapper.props("modelValue")).toHaveLength(2);
		expect(wrapper.text()).toContain("Header");
		expect(button(wrapper, "Remove this header").exists()).toBe(true);
		expect(fieldInput(wrapper, "Password", "Value of the header").exists()).toBe(true);

		await setField(wrapper, "TextInput", "Header", "X-Team");
		expect(wrapper.find('[data-stub="Button"][data-label="Remove X-Team"]').exists()).toBe(true);
		await click(wrapper, '[data-stub="Button"][data-label="Remove X-Team"]');
		expect(wrapper.props("modelValue")).toEqual([{ name: "", value: "" }]);
	});

	it("fixes the names, without Add or Remove", () => {
		const wrapper = mount(HeadersInput, { props: { modelValue: [{ name: "Authorization", value: "" }], namesFixed: true } });
		expect(fieldInput(wrapper, "TextInput", "Header").element.disabled).toBe(true);
		expect(button(wrapper, "Add header").exists()).toBe(false);
		expect(button(wrapper, "Remove Authorization").exists()).toBe(false);
		expect(wrapper.find('[data-stub="Password"]').exists()).toBe(true);
	});
});

describe("ConnectorsPanel", () => {
	it("shows the error, and tries again", async () => {
		connectorsError.value = "Server error";
		vi.mocked(loadConnectors).mockRejectedValueOnce(new Error("again"));
		const wrapper = mount(ConnectorsPanel);
		expect(wrapper.text()).toContain("The connectors could not load");
		expect(wrapper.text()).toContain("Server error");
		expect(button(wrapper, "Add connector").exists()).toBe(false);
		await click(wrapper, '[data-stub="Button"][data-label="Try again"]');
		expect(loadConnectors).toHaveBeenCalledTimes(1);
	});

	it("shows rows while the list loads", () => {
		const wrapper = mount(ConnectorsPanel);
		expect(wrapper.find('[aria-label="Loading connectors"]').exists()).toBe(true);
		expect(wrapper.findAll('[data-stub="Skeleton"]').length).toBeGreaterThan(0);
	});

	it("lists the connectors, and opens Add connector from the header", async () => {
		connectors.value = [makeConnector(), makeConnector({ name: "Notion" })];
		const wrapper = mount(ConnectorsPanel);
		expect(wrapper.findAllComponents(ConnectorRow)).toHaveLength(2);
		expect(wrapper.text()).toContain("Ponder asks you before it uses a tool that changes something.");
		const dialog = wrapper.findComponent(AddConnectorDialog);
		expect(dialog.props("open")).toBe(false);
		await click(wrapper, '[data-stub="Button"][data-label="Add connector"]');
		expect(dialog.props("open")).toBe(true);
		await click(wrapper, "[data-dialog-close]");
		expect(dialog.props("open")).toBe(false);
	});

	it("shows the empty state with its own Add connector", async () => {
		connectors.value = [];
		const wrapper = mount(ConnectorsPanel);
		expect(wrapper.find('[data-slot="connectors-empty"]').exists()).toBe(true);
		await click(wrapper, '[data-slot="connectors-empty"] [data-stub="Button"][data-label="Add connector"]');
		expect(wrapper.findComponent(AddConnectorDialog).props("open")).toBe(true);
	});
});

describe("AddConnectorDialog", () => {
	type Found = Extract<Probe, { ok: true }>;
	const found = (over: Partial<Found> = {}): Found => ({ ok: true, transport: "http", auth: "none", message: "No sign-in needed.", ...over });
	const popup = { close: vi.fn(), closed: false, focus: vi.fn() } satisfies Partial<Window>;
	const asWindow = (value: unknown) => value as Window;

	async function mountDialog() {
		const wrapper = mount(AddConnectorDialog, {
			props: { open: false, "onUpdate:open": (value: boolean) => wrapper.setProps({ open: value }) },
		});
		await wrapper.setProps({ open: true });
		await flushPromises();
		return wrapper;
	}
	/** Types the URL, and lets the debounced check run with the answer given. */
	async function typeUrl(wrapper: Wrapper, url: string, answer?: Probe | Error) {
		if (answer instanceof Error) vi.mocked(probeServer).mockRejectedValueOnce(answer);
		else if (answer) vi.mocked(probeServer).mockResolvedValueOnce(answer);
		await setField(wrapper, "TextInput", "Server URL", url);
		if (answer) {
			debounced.pending?.();
			await flushPromises();
		}
	}
	const submit = async (wrapper: Wrapper) => {
		await wrapper.find("form").trigger("submit");
		await flushPromises();
	};
	const nameValue = (wrapper: Wrapper) => fieldValue(wrapper, "TextInput", "Name");

	it("checks the URL a moment after typing, and names the connector from the server", async () => {
		const wrapper = await mountDialog();
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-title")).toBe("Add connector");
		expect(wrapper.text()).toContain("The address of a remote MCP server.");
		await typeUrl(wrapper, "https://mcp.linear.app/mcp");
		expect(wrapper.text()).toContain("Checking the server…");
		vi.mocked(probeServer).mockResolvedValueOnce(found({ name: "  Linear MCP " }));
		debounced.pending?.();
		await flushPromises();
		expect(probeServer).toHaveBeenCalledWith("https://mcp.linear.app/mcp");
		expect(wrapper.text()).toContain("No sign-in needed.");
		expect(wrapper.find(".lucide-circle-check").exists()).toBe(true);
		expect(nameValue(wrapper)).toBe("Linear MCP");
		expect(button(wrapper, "Add").attributes("disabled")).toBeUndefined();
	});

	it("makes a name from the address, but not from an IP or a bad URL", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		expect(nameValue(wrapper)).toBe("Linear");
		await typeUrl(wrapper, "http://10.0.0.1/mcp", found());
		expect(nameValue(wrapper)).toBe("");
		await typeUrl(wrapper, "https://api.notion.com/mcp", found());
		expect(nameValue(wrapper)).toBe("Notion");
		await typeUrl(wrapper, "not a url", found());
		expect(nameValue(wrapper)).toBe("");
	});

	it("keeps a name the person typed", async () => {
		const wrapper = await mountDialog();
		await setField(wrapper, "TextInput", "Name", "My server");
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found({ name: "Linear" }));
		expect(nameValue(wrapper)).toBe("My server");
	});

	it("says why the check failed, and checks again", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://bad.example.com", { ok: false, message: "No MCP server answered." });
		expect(wrapper.text()).toContain("No MCP server answered.");
		expect(wrapper.find(".lucide-circle-alert").exists()).toBe(true);
		expect(button(wrapper, "Add").attributes("disabled")).toBeDefined();

		vi.mocked(probeServer).mockRejectedValueOnce(new Error("Network error"));
		await click(wrapper, '[data-stub="Button"][data-label="Check again"]');
		debounced.pending?.();
		await flushPromises();
		expect(wrapper.text()).toContain("Network error");

		await typeUrl(wrapper, "https://worse.example.com", new Error("x"));
		vi.mocked(probeServer).mockRejectedValueOnce("odd");
		await click(wrapper, '[data-stub="Button"][data-label="Check again"]');
		debounced.pending?.();
		await flushPromises();
		expect(wrapper.text()).toContain("Could not check the server.");
	});

	it("drops an answer for a URL that changed, and reuses a server it found", async () => {
		const wrapper = await mountDialog();
		const late = deferred<Probe>();
		const lateFailure = deferred<Probe>();
		vi.mocked(probeServer).mockReturnValueOnce(late.promise).mockReturnValueOnce(lateFailure.promise);
		await typeUrl(wrapper, "https://one.example.com");
		debounced.pending?.();
		await typeUrl(wrapper, "https://two.example.com");
		debounced.pending?.();
		await typeUrl(wrapper, "https://three.example.com");
		late.resolve(found({ name: "One" }));
		lateFailure.reject(new Error("late"));
		await flushPromises();
		expect(wrapper.text()).toContain("Checking the server…");
		expect(nameValue(wrapper)).toBe("");

		// Spaces only: the same URL, so no new check.
		await setField(wrapper, "TextInput", "Server URL", "https://three.example.com  ");
		expect(debounced.pending).toBeDefined();

		await typeUrl(wrapper, "https://linear.app/mcp", found({ name: "Linear" }));
		await typeUrl(wrapper, "");
		expect(wrapper.text()).toContain("The address of a remote MCP server.");
		vi.mocked(probeServer).mockClear();
		await typeUrl(wrapper, "https://linear.app/mcp");
		expect(probeServer).not.toHaveBeenCalled();
		expect(wrapper.text()).toContain("No sign-in needed.");
	});

	it("needs an API key for a server that asks for one", async () => {
		const wrapper = await mountDialog();
		await click(wrapper, '[data-stub="Button"][data-label="Advanced"]');
		await typeUrl(wrapper, "https://keyed.example.com/mcp", found({ auth: "headers", message: "Needs an API key." }));
		expect(wrapper.find(".lucide-key-round").exists()).toBe(true);
		expect(wrapper.text()).toContain("API key");
		expect(wrapper.text()).not.toContain("Your own OAuth app");
		expect(wrapper.text()).not.toContain("Sent with every request to this server.");
		expect(button(wrapper, "Add").attributes("disabled")).toBeDefined();
		await click(wrapper, '[data-stub="Button"][data-label="Add header"]');
		expect(wrapper.findAll('[data-stub="Password"]')).toHaveLength(2);
		await click(wrapper, '[data-stub="Button"][data-label="Remove this header"]');
		await setField(wrapper, "Password", "Value of Authorization", "sk-1");

		const connector = makeConnector({ name: "Keyed", auth: "headers", tools: [] });
		vi.mocked(addConnector).mockResolvedValueOnce({ connector });
		await submit(wrapper);
		expect(addConnector).toHaveBeenCalledWith({
			name: "Keyed",
			url: "https://keyed.example.com/mcp",
			transport: "http",
			auth: "headers",
			headers: [{ name: "Authorization", value: "sk-1" }],
		});
		expect(wrapper.text()).toContain("Keyed is connected");
		expect(wrapper.text()).toContain("The server lists no tools yet.");
		expect(wrapper.find('[data-stub="Dialog"]').attributes("data-title")).toBe("");
	});

	it("does not add until the form is complete", async () => {
		const wrapper = await mountDialog();
		await submit(wrapper);
		await typeUrl(wrapper, "http://10.0.0.1/mcp", found());
		expect(nameValue(wrapper)).toBe("");
		await submit(wrapper);
		expect(addConnector).not.toHaveBeenCalled();
	});

	it("says what the new connector's tools do, and opens its page", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		const connector = makeConnector({ tools: [makeTool({ rule: "allow" }), makeTool({ name: "b", rule: "allow" })] });
		vi.mocked(addConnector).mockResolvedValueOnce({ connector });
		await submit(wrapper);
		expect(wrapper.text()).toContain("2 tools. They only read, so Ponder uses them without asking.");
		await click(wrapper, '[data-stub="Button"][data-label="Review tools"]');
		expect(settings.connector).toBe(connector.id);
		expect(wrapper.props("open")).toBe(false);
	});

	it("says which tools ask first, and Done closes", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		vi.mocked(addConnector).mockResolvedValueOnce({ connector: makeConnector() });
		await submit(wrapper);
		expect(wrapper.text()).toContain("2 tools. Ponder uses the 1 that only read, and asks you before it uses the other 1.");
		await click(wrapper, '[data-stub="Button"][data-label="Done"]');
		expect(wrapper.props("open")).toBe(false);
	});

	it("shows why the add failed", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		vi.mocked(addConnector).mockRejectedValueOnce(new Error("Already added"));
		await submit(wrapper);
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Already added");
		vi.mocked(addConnector).mockRejectedValueOnce("x");
		await submit(wrapper);
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("The connector was not added.");
	});

	it("signs in with OAuth in a popup, with the person's own app", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth", transport: "sse", message: "Sign in with GitHub." }));
		expect(wrapper.find(".lucide-log-in").exists()).toBe(true);
		expect(button(wrapper, "Connect").exists()).toBe(true);
		await click(wrapper, '[data-stub="Button"][data-label="Advanced"]');
		expect(wrapper.text()).toContain("Your own OAuth app");
		expect(wrapper.text()).toContain("Sent with every request");
		await setField(wrapper, "TextInput", "Client ID", " id-1 ");
		await setField(wrapper, "Password", "Client secret", " secret-1 ");
		await click(wrapper, '[data-stub="Button"][data-label="Copy the redirect URL"]');
		expect(writeText).toHaveBeenCalledWith(`${location.origin}/oauth/mcp/callback`);
		expect(toast.success).toHaveBeenCalledWith("Copied the redirect URL");

		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://github.com/login/oauth?state=1" });
		const end = deferred<SignInEnd>();
		vi.mocked(waitForSignIn).mockReturnValueOnce(end.promise);
		await submit(wrapper);
		expect(addConnector).toHaveBeenCalledWith(expect.objectContaining({ auth: "oauth", transport: "sse", clientId: "id-1", clientSecret: "secret-1" }));
		expect(goToSignIn).toHaveBeenCalledWith(popup, "https://github.com/login/oauth?state=1");
		expect(wrapper.text()).toContain("Sign in to Github in the new window");

		const connector = makeConnector({ name: "Github" });
		vi.mocked(loadConnectors).mockImplementationOnce(() => {
			connectors.value = [connector];
			return Promise.resolve();
		});
		end.resolve({ kind: "answered", message: { type: "ponder:connector-sign-in", ok: true, id: connector.id } });
		await flushPromises();
		expect(wrapper.text()).toContain("Github is connected");
	});

	it("leaves the secret out when only the client ID is given, and closes with a toast when the connector is not in the list", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		await click(wrapper, '[data-stub="Button"][data-label="Advanced"]');
		await setField(wrapper, "TextInput", "Client ID", "id-2");
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		vi.mocked(waitForSignIn).mockResolvedValueOnce({ kind: "answered", message: { type: "ponder:connector-sign-in", ok: true, id: "missing" } });
		vi.mocked(loadConnectors).mockRejectedValueOnce(new Error("no list"));
		await submit(wrapper);
		expect(addConnector).toHaveBeenCalledWith(expect.objectContaining({ clientId: "id-2", clientSecret: undefined }));
		expect(toast.success).toHaveBeenCalledWith("Connected");
		expect(wrapper.props("open")).toBe(false);
	});

	it("shows why the sign-in did not finish, or that it closed or was cancelled", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		const ends: SignInEnd[] = [
			{ kind: "answered", message: { type: "ponder:connector-sign-in", ok: false, error: "Access denied" } },
			{ kind: "answered", message: { type: "ponder:connector-sign-in", ok: false } },
			{ kind: "closed" },
			{ kind: "cancelled" },
		];
		const texts = ["Access denied", "The sign-in did not finish.", "The sign-in window closed", "Sign-in cancelled"];
		for (const [index, end] of ends.entries()) {
			vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
			vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
			vi.mocked(waitForSignIn).mockResolvedValueOnce(end);
			await submit(wrapper);
			expect(wrapper.find('[data-stub="Alert"]').text()).toContain(texts[index]);
		}
	});

	it("goes to the sign-in in this tab when the popup is blocked", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		vi.mocked(openSignInWindow).mockReturnValueOnce(null);
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		await submit(wrapper);
		expect(goToSignIn).toHaveBeenCalledWith(null, "https://x/auth");
		expect(waitForSignIn).not.toHaveBeenCalled();
		expect(button(wrapper, "Connect").attributes("data-loading")).toBe("true");
	});

	it("closes the popup when the server needed no sign-in after all", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ connector: makeConnector({ name: "Github" }) });
		await submit(wrapper);
		expect(popup.close).toHaveBeenCalled();
		expect(wrapper.text()).toContain("Github is connected");
	});

	it("cancels the wait, closing the popup, and takes a late answer", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		let onLate: ((message: SignInMessage) => void) | undefined;
		const end = deferred<SignInEnd>();
		vi.mocked(waitForSignIn).mockImplementationOnce((_popup, options) => {
			onLate = options.onLate;
			return end.promise;
		});
		await submit(wrapper);
		// A late answer while the wait is live counts.
		onLate?.({ type: "ponder:connector-sign-in", ok: false, error: "Late refusal" });
		await flushPromises();
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Late refusal");

		// A new attempt that the person cancels.
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		vi.mocked(waitForSignIn).mockReturnValueOnce(deferred<SignInEnd>().promise);
		await submit(wrapper);
		popup.close.mockClear();
		await click(wrapper, '[data-stub="Button"][data-label="Cancel"]');
		expect(popup.close).toHaveBeenCalled();
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Sign-in cancelled");
		// The first wait ends now, and an old late answer: both are dropped.
		end.resolve({ kind: "closed" });
		onLate?.({ type: "ponder:connector-sign-in", ok: true, id: "x" });
		await flushPromises();
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("Sign-in cancelled");
	});

	it("drops an add that ends after the dialog closed", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		const added = deferred<Awaited<ReturnType<typeof addConnector>>>();
		vi.mocked(addConnector).mockReturnValueOnce(added.promise);
		await submit(wrapper);
		await wrapper.setProps({ open: false });
		added.resolve({ connector: makeConnector() });
		await flushPromises();
		expect(wrapper.text()).not.toContain("is connected");

		await wrapper.setProps({ open: true });
		await typeUrl(wrapper, "https://mcp.linear.app/mcp", found());
		const failed = deferred<Awaited<ReturnType<typeof addConnector>>>();
		vi.mocked(addConnector).mockReturnValueOnce(failed.promise);
		await submit(wrapper);
		await click(wrapper, '[data-stub="Button"][data-label="Cancel"]');
		failed.reject(new Error("late"));
		await flushPromises();
		await wrapper.setProps({ open: true });
		expect(wrapper.find('[data-stub="Alert"]').exists()).toBe(false);
	});

	it("drops a sign-in that ends after the dialog closed", async () => {
		const wrapper = await mountDialog();
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		const end = deferred<SignInEnd>();
		vi.mocked(waitForSignIn).mockReturnValueOnce(end.promise);
		await submit(wrapper);
		const loaded = deferred<void>();
		vi.mocked(loadConnectors).mockReturnValueOnce(loaded.promise);
		end.resolve({ kind: "answered", message: { type: "ponder:connector-sign-in", ok: true, id: "x" } });
		await flushPromises();
		await wrapper.setProps({ open: false });
		loaded.resolve();
		await flushPromises();
		expect(toast.success).not.toHaveBeenCalledWith("Connected");

		await wrapper.setProps({ open: true });
		await typeUrl(wrapper, "https://mcp.github.com/mcp", found({ auth: "oauth" }));
		vi.mocked(openSignInWindow).mockReturnValueOnce(asWindow(popup));
		vi.mocked(addConnector).mockResolvedValueOnce({ authorizeUrl: "https://x/auth" });
		const second = deferred<SignInEnd>();
		vi.mocked(waitForSignIn).mockReturnValueOnce(second.promise);
		await submit(wrapper);
		await wrapper.setProps({ open: false });
		second.resolve({ kind: "closed" });
		await flushPromises();
		await wrapper.setProps({ open: true });
		expect(wrapper.find('[data-stub="Alert"]').exists()).toBe(false);
	});

	it("shows the headers and the OAuth app before the server is known", async () => {
		const wrapper = await mountDialog();
		await click(wrapper, '[data-stub="Button"][data-label="Advanced"]');
		expect(wrapper.text()).toContain("Your own OAuth app");
		expect(wrapper.text()).toContain("Sent with every request to this server.");
		await click(wrapper, '[data-stub="Button"][data-label="Add header"]');
		expect(wrapper.findAll('[data-stub="Password"][data-label="Value of the header"]')).toHaveLength(1);
		await click(wrapper, '[data-stub="Button"][data-label="Advanced"]');
		expect(wrapper.text()).not.toContain("Your own OAuth app");
		await click(wrapper, '[data-stub="Button"][data-label="Cancel"]');
		expect(wrapper.props("open")).toBe(false);
	});

	it("closes from the dialog's own close button", async () => {
		const wrapper = await mountDialog();
		await click(wrapper, "[data-dialog-close]");
		expect(wrapper.props("open")).toBe(false);
	});
});
