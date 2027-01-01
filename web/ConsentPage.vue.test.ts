// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsentInfo } from "./oauth";

const mocks = vi.hoisted(() => ({
	loadConsentInfo: vi.fn<(q: string) => Promise<ConsentInfo>>(),
	submitConsent: vi.fn<(input: { accept: boolean; scope?: string; oauthQuery: string }) => Promise<string>>(),
}));

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, loading: Boolean, disabled: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", "data-label": props.label, disabled: props.disabled, onClick: () => emit("click") }, [props.label, slots.default?.()]),
	});
	const Switch = vue.defineComponent({
		name: "Switch",
		props: { modelValue: Boolean, disabled: Boolean },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("input", {
					type: "checkbox",
					"data-switch": "write",
					checked: props.modelValue,
					disabled: props.disabled,
					onChange: () => emit("update:modelValue", !props.modelValue),
				}),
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
	return { Button, Switch, Alert, Badge };
});

vi.mock("frappe-ui", () => stubs);
vi.mock("./BrandLogo.vue", () => ({ default: { template: "<div data-logo />" } }));
vi.mock("./oauth", () => ({
	extractConsentQuery: (search: string) => (search.startsWith("?") ? search.slice(1) : search),
	loadConsentInfo: (q: string) => mocks.loadConsentInfo(q),
	submitConsent: (input: { accept: boolean; scope?: string; oauthQuery: string }) => mocks.submitConsent(input),
}));

import ConsentPage from "./ConsentPage.vue";

const ADMIN_INFO: ConsentInfo = {
	client: { id: "c1", name: "Claude Code", uri: "https://claude.ai", redirectUri: "http://127.0.0.1:4321/cb" },
	requestedScopes: ["openid", "profile", "email", "offline_access", "mcp:read", "mcp:write"],
	appName: "Acme AI",
	mcpUrl: "https://chat.acme.test/mcp",
	principal: { email: "boss@acme.test", name: "Boss", role: "admin", adminScope: "org" },
	canApprove: true,
	reason: null,
};

describe("ConsentPage.vue", () => {
	const assign = vi.fn();

	beforeEach(() => {
		mocks.loadConsentInfo.mockReset();
		mocks.submitConsent.mockReset();
		assign.mockReset();
		Object.defineProperty(window, "location", {
			configurable: true,
			value: {
				pathname: "/consent",
				search: "?client_id=c1&sig=abc&exp=9999999999",
				origin: "https://chat.acme.test",
				assign,
			},
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("renders client details, updates CTA when downgrading to read-only, and redirects on allow", async () => {
		mocks.loadConsentInfo.mockResolvedValue(ADMIN_INFO);
		mocks.submitConsent.mockResolvedValue("http://127.0.0.1:4321/cb?code=xyz");

		const wrapper = mount(ConsentPage);
		await flushPromises();

		expect(wrapper.text()).toContain("Connect Claude Code");
		expect(wrapper.text()).toContain("boss@acme.test");
		expect(wrapper.text()).toContain("Org admin");
		expect(wrapper.text()).not.toContain("Returns to this device");
		expect(wrapper.text()).not.toContain("127.0.0.1:4321");
		expect(wrapper.text()).toContain("App site · claude.ai");
		expect(wrapper.text()).toContain("Stay connected");
		expect(wrapper.text()).toContain("See your name and email");
		expect(wrapper.text()).toContain("Change roles, ban or sign out users");
		expect(wrapper.text()).toContain("Chat messages, private workspaces, and secret credentials are never shared.");
		expect(wrapper.get('[data-slot="consent-allow"]').text()).toContain("Allow read and write");

		// Toggle write access off -> CTA reflects read-only, write summary stays visible (zero reflow), and only read scopes are submitted.
		await wrapper.get('input[data-switch="write"]').trigger("change");
		expect(wrapper.get('[data-slot="consent-allow"]').text()).toContain("Allow read-only");
		expect(wrapper.text()).toContain("Change roles, ban or sign out users");

		await wrapper.get('[data-slot="consent-allow"]').trigger("click");
		await flushPromises();

		expect(mocks.submitConsent).toHaveBeenCalledWith({
			accept: true,
			scope: "openid profile email offline_access mcp:read",
			oauthQuery: "client_id=c1&sig=abc&exp=9999999999",
		});
		expect(assign).toHaveBeenCalledWith("http://127.0.0.1:4321/cb?code=xyz");
	});

	it("accepts full requested scopes by omitting scope when write access stays enabled", async () => {
		mocks.loadConsentInfo.mockResolvedValue(ADMIN_INFO);
		mocks.submitConsent.mockResolvedValue("http://127.0.0.1:4321/cb?code=full");

		const wrapper = mount(ConsentPage);
		await flushPromises();

		await wrapper.get('[data-slot="consent-allow"]').trigger("click");
		await flushPromises();

		expect(mocks.submitConsent).toHaveBeenCalledWith({
			accept: true,
			scope: undefined,
			oauthQuery: "client_id=c1&sig=abc&exp=9999999999",
		});
		expect(assign).toHaveBeenCalledWith("http://127.0.0.1:4321/cb?code=full");
	});

	it("replaces permissions with a jargon-free EmptyState for non-admins and sends access_denied on return", async () => {
		mocks.loadConsentInfo.mockResolvedValue({
			...ADMIN_INFO,
			principal: { email: "may@acme.test", name: "May", role: "user", adminScope: null },
			canApprove: false,
			reason: "MCP access is currently available only to Acme AI organisation admins.",
		});
		mocks.submitConsent.mockResolvedValue("http://127.0.0.1:4321/cb?error=access_denied");

		const wrapper = mount(ConsentPage);
		await flushPromises();

		expect(wrapper.text()).toContain("Organisation admin required");
		expect(wrapper.text()).toContain("Only Acme AI organisation admins can connect Claude Code.");
		expect(wrapper.text()).not.toContain("MCP");
		expect(wrapper.find('[data-slot="consent-allow"]').exists()).toBe(false);
		expect(wrapper.find('input[data-switch="write"]').exists()).toBe(false);

		await wrapper.get('[data-slot="consent-deny"]').trigger("click");
		await flushPromises();
		expect(mocks.submitConsent).toHaveBeenCalledWith({
			accept: false,
			scope: undefined,
			oauthQuery: "client_id=c1&sig=abc&exp=9999999999",
		});
		expect(assign).toHaveBeenCalledWith("http://127.0.0.1:4321/cb?error=access_denied");
	});

	it("shows a branded EmptyState on expired link errors without echoing server jargon", async () => {
		mocks.loadConsentInfo.mockRejectedValue(new Error("This authorization link has expired or is invalid."));

		const wrapper = mount(ConsentPage);
		await flushPromises();

		expect(wrapper.text()).toContain("This connection link no longer works");
		expect(wrapper.text()).toContain("Start a new connection from the app you are connecting.");
		expect(wrapper.text()).toContain("Back to");
		expect(wrapper.find('[data-slot="consent-allow"]').exists()).toBe(false);

		await wrapper.find("button").trigger("click");
		expect(assign).toHaveBeenCalledWith("/");
	});

	it("renders remote redirect hosts, non-standard and identity-only scopes, transient retry, and submit errors", async () => {
		mocks.loadConsentInfo.mockRejectedValueOnce(new Error("503 upstream timeout"));
		const wrapper = mount(ConsentPage);
		await flushPromises();

		expect(wrapper.text()).toContain("Could not load connection request");
		expect(wrapper.text()).toContain("Try again");

		mocks.loadConsentInfo.mockResolvedValueOnce({
			...ADMIN_INFO,
			client: { id: "c2", name: "Web Helper", uri: "https://helper.example", redirectUri: "https://app.example/cb" },
			requestedScopes: ["openid", "custom:read"],
			principal: { email: "lead@acme.test", name: "Lead", role: "user", adminScope: "team" },
		});
		const retryBtn = wrapper.findAll("button").find((b) => b.text() === "Try again");
		expect(retryBtn).toBeDefined();
		await retryBtn?.trigger("click");
		await flushPromises();

		expect(wrapper.text()).toContain("Team admin");
		expect(wrapper.text()).toContain("Verify your identity");
		expect(wrapper.text()).toContain("Other permission");
		expect(wrapper.text()).toContain("Returns to app.example");
		expect(wrapper.text()).toContain("App site · helper.example");
		expect(wrapper.get('[data-slot="consent-allow"]').text()).toContain("Continue");

		mocks.submitConsent.mockRejectedValueOnce(new Error("Consent expired"));
		await wrapper.get('[data-slot="consent-allow"]').trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Consent expired");
	});

	it("handles missing query strings and profile/email-only scopes cleanly", async () => {
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { pathname: "/consent", search: "", origin: "https://chat.acme.test", assign },
		});
		const emptyWrapper = mount(ConsentPage);
		await flushPromises();
		expect(emptyWrapper.text()).toContain("This connection link no longer works");

		Object.defineProperty(window, "location", {
			configurable: true,
			value: { pathname: "/consent", search: "?client_id=c1", origin: "https://chat.acme.test", assign },
		});
		mocks.loadConsentInfo.mockResolvedValueOnce({
			...ADMIN_INFO,
			client: { id: "c3", name: "Profile App", uri: "not a url", redirectUri: null },
			requestedScopes: ["profile"],
		});
		const profileWrapper = mount(ConsentPage);
		await flushPromises();
		expect(profileWrapper.text()).toContain("See your name");
		expect(profileWrapper.text()).toContain("App site · not a url");
	});
});
