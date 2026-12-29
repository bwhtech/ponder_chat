// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import { setAppName } from "../../brand";
import type { EmailData } from "../api";
import { useEmailForm } from "../lib/email-form";
import EmailSettings from "./EmailSettings.vue";

const mocks = vi.hoisted(() => {
	class FakeApiError extends Error {
		errors: string[];
		constructor(message: string, errors: string[] = []) {
			super(message);
			this.errors = errors;
		}
	}
	return {
		FakeApiError,
		get: vi.fn<() => Promise<EmailData>>(),
		putSmtp: vi.fn<(arg: { json: Record<string, unknown> }) => Promise<EmailData>>(),
		deleteSmtp: vi.fn<() => Promise<EmailData>>(),
		postTest: vi.fn<(arg: { json: Record<string, unknown> }) => Promise<{ ok: boolean; to: string; via: "smtp" | "cloudflare"; provider: string | null; host: string | null }>>(),
		getTools: vi.fn<() => Promise<{ tools: { name: string; enabled: boolean }[] }>>(),
		putTool: vi.fn<(arg: { param: { name: string }; json: { enabled: boolean } }) => Promise<{ enabled: boolean }>>(),
		confirm: vi.fn<(opts: { message?: string; onConfirm: () => Promise<void> | void }) => void>(),
		toast: { success: vi.fn(), error: vi.fn() },
		viewerEmail: "admin@example.org",
	};
});

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		Badge: defineComponent({
			props: { label: String, theme: String },
			setup: (props) => () => h("span", { "data-badge": props.theme }, props.label),
		}),
		Button: defineComponent({
			props: { label: String, type: String, disabled: Boolean, loading: Boolean },
			setup:
				(props, { attrs }) =>
				() =>
					h(
						"button",
						{
							type: props.type ?? "button",
							disabled: props.disabled,
							"data-loading": String(props.loading),
							onClick: attrs.onClick,
						},
						props.label,
					),
		}),
		FormControl: defineComponent({
			props: { modelValue: String, label: String, error: String, type: String, placeholder: String, disabled: Boolean, options: Array },
			emits: ["update:modelValue"],
			setup:
				(props, { emit }) =>
				() =>
					h("label", [
						h("span", props.label),
						props.type === "select"
							? h("select", {
									"aria-label": props.label,
									value: props.modelValue,
									disabled: props.disabled,
									onChange: (e: Event) => emit("update:modelValue", (e.target as HTMLSelectElement).value),
								})
							: h("input", {
									type: props.type ?? "text",
									"aria-label": props.label,
									placeholder: props.placeholder,
									value: props.modelValue,
									disabled: props.disabled,
									onInput: (e: Event) => emit("update:modelValue", (e.target as HTMLInputElement).value),
								}),
						props.error ? h("span", { "data-error": props.label }, props.error) : null,
					]),
		}),
		Password: defineComponent({
			props: { modelValue: String, label: String, description: String, error: String, placeholder: String, disabled: Boolean },
			emits: ["update:modelValue"],
			setup:
				(props, { emit }) =>
				() =>
					h("label", [
						h("span", props.label),
						h("input", {
							type: "password",
							"aria-label": props.label,
							placeholder: props.placeholder,
							value: props.modelValue,
							disabled: props.disabled,
							onInput: (e: Event) => emit("update:modelValue", (e.target as HTMLInputElement).value),
						}),
						props.description ? h("span", { "data-help": props.label }, props.description) : null,
						props.error ? h("span", { "data-error": props.label }, props.error) : null,
					]),
		}),
		SettingsRow: defineComponent({
			props: { title: String, description: String },
			setup:
				(props, { slots }) =>
				() =>
					h("div", { "data-settings-row": props.title }, [h("span", props.title), h("span", props.description), slots.default?.()]),
		}),
		Switch: defineComponent({
			props: { modelValue: Boolean, disabled: Boolean },
			emits: ["update:modelValue"],
			setup:
				(props, { emit, attrs }) =>
				() =>
					h("input", {
						type: "checkbox",
						role: "switch",
						"aria-label": attrs["aria-label"],
						checked: props.modelValue,
						disabled: props.disabled,
						onChange: (e: Event) => emit("update:modelValue", (e.target as HTMLInputElement).checked),
					}),
		}),
		Skeleton: defineComponent({ setup: () => () => h("div", { "data-skeleton": "" }) }),
		dialog: { confirm: mocks.confirm },
		toast: mocks.toast,
	};
});

vi.mock("../../EmptyState.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { title: String, body: String },
			setup:
				(props, { slots }) =>
				() =>
					h("div", { "data-empty": "" }, [h("h3", props.title), h("p", props.body), slots.default?.()]),
		}),
	};
});

vi.mock("../store", () => ({
	viewer: ref({ user: { email: mocks.viewerEmail } }),
}));

vi.mock("../api", () => ({
	admin: {
		email: {
			$get: () => mocks.get(),
			smtp: {
				$put: (arg: { json: Record<string, unknown> }) => mocks.putSmtp(arg),
				$delete: () => mocks.deleteSmtp(),
			},
			test: {
				$post: (arg: { json: Record<string, unknown> }) => mocks.postTest(arg),
			},
		},
		tools: {
			$get: () => mocks.getTools(),
			":name": { $put: (arg: { param: { name: string }; json: { enabled: boolean } }) => mocks.putTool(arg) },
		},
	},
	ApiError: mocks.FakeApiError,
	unwrap: <T>(promise: Promise<T>) => promise,
}));

const NONE: EmailData = { source: "none", smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" };
const OUTLOOK: EmailData = {
	source: "smtp",
	smtp: {
		provider: "outlook",
		host: "smtp.office365.com",
		port: 587,
		tls: "starttls",
		fromEmail: "bot@company.org",
		username: "bot@company.org",
		senderName: "Acme AI",
		hasPassword: true,
		passwordUnreadable: false,
		updatedAt: "2026-12-08T00:00:00.000Z",
		updatedBy: "Ada",
	},
	cloudflareFrom: null,
	defaultSenderName: "Ponder Chat",
};

function mountEmailSettings(heading = false) {
	return mount(
		defineComponent({
			setup() {
				const form = useEmailForm();
				return () => h(EmailSettings, { form, heading });
			},
		}),
	);
}

beforeEach(() => {
	mocks.getTools.mockResolvedValue({
		tools: [
			{ name: "web_search", enabled: false },
			{ name: "send_email", enabled: true },
		],
	});
});
afterEach(() => {
	setAppName("Ponder Chat");
	vi.clearAllMocks();
});

describe("EmailSettings", () => {
	it("saves Outlook SMTP settings with a custom sender name and updates the live preview", async () => {
		setAppName("Foundation AI");
		mocks.get.mockResolvedValue(NONE);
		mocks.putSmtp.mockResolvedValue(OUTLOOK);

		const wrapper = mountEmailSettings();
		await flushPromises();

		expect(wrapper.get("[data-badge]").text()).toBe("Not set up");
		await wrapper.get('input[aria-label="Sender name"]').setValue("Acme AI");
		await wrapper.get('input[aria-label="Email address"]').setValue("bot@company.org");
		await wrapper.get('input[aria-label="Password"]').setValue("secret-123");

		expect(wrapper.text()).toContain("Acme AI");
		expect(wrapper.text()).toContain("482910 is your OTP for Foundation AI.");

		await wrapper.get("form").trigger("submit");
		await flushPromises();

		expect(mocks.putSmtp).toHaveBeenCalledWith({
			json: {
				provider: "outlook",
				fromEmail: "bot@company.org",
				senderName: "Acme AI",
				password: "secret-123",
			},
		});
		expect(wrapper.get("[data-badge]").text()).toBe("Configured");
		expect((wrapper.get('input[aria-label="Password"]').element as HTMLInputElement).value).toBe("");
		expect((wrapper.get('input[aria-label="Password"]').element as HTMLInputElement).placeholder).toBe("Leave blank to keep");
		expect(mocks.toast.success).toHaveBeenCalledWith("Email settings saved");
	});

	it("preserves green test banner when saving the exact tested config, and clears it if edited before saving", async () => {
		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.postTest.mockResolvedValue({ ok: true, to: "admin@example.org", via: "smtp", provider: "outlook", host: "smtp.office365.com" });
		mocks.putSmtp.mockResolvedValue({ ...OUTLOOK, smtp: { ...OUTLOOK.smtp!, senderName: "Tested AI" } });

		const wrapper = mountEmailSettings();
		await flushPromises();

		await wrapper.get('input[aria-label="Sender name"]').setValue("Tested AI");
		await wrapper.findAll("form")[1]!.trigger("submit");
		await flushPromises();
		expect(wrapper.get('[role="status"]').text()).toContain("Accepted by smtp.office365.com");

		// Saving the exact tested config preserves the green confirmation banner across hydration.
		await wrapper.findAll("form")[0]!.trigger("submit");
		await flushPromises();
		expect(wrapper.get('[role="status"]').text()).toContain("Accepted by smtp.office365.com");

		// Editing after test makes it stale, and saving without re-testing clears it instead of faking fresh.
		await wrapper.get('input[aria-label="Sender name"]').setValue("Untested AI");
		expect(wrapper.get('[role="status"]').text()).toContain("Settings changed since the last test");
		mocks.putSmtp.mockResolvedValue({ ...OUTLOOK, smtp: { ...OUTLOOK.smtp!, senderName: "Untested AI" } });
		await wrapper.findAll("form")[0]!.trigger("submit");
		await flushPromises();
		expect(wrapper.find('[role="status"]').exists()).toBe(false);
	});

	it("clears entered password when switching providers and reveals custom server fields", async () => {
		mocks.get.mockResolvedValue(NONE);
		const wrapper = mountEmailSettings();
		await flushPromises();

		await wrapper.get('input[aria-label="Password"]').setValue("outlook-secret");
		const radios = wrapper.findAll('input[type="radio"]');
		expect(radios.map((radio) => (radio.element as HTMLInputElement).value)).toEqual(["outlook", "gmail", "custom"]);

		await radios[1]!.setValue(true);
		expect(wrapper.find('input[aria-label="App password"]').exists()).toBe(true);
		expect((wrapper.get('input[aria-label="App password"]').element as HTMLInputElement).value).toBe("");
		expect(wrapper.find('input[aria-label="SMTP host"]').exists()).toBe(false);

		await radios[2]!.setValue(true);
		expect(wrapper.find('input[aria-label="SMTP host"]').exists()).toBe(true);
		expect(wrapper.find('input[aria-label="Port"]').exists()).toBe(true);
		expect(wrapper.find('input[aria-label="SMTP username (optional)"]').exists()).toBe(true);
	});

	it("shows field error when SMTP rejects credentials", async () => {
		mocks.get.mockResolvedValue(NONE);
		mocks.putSmtp.mockRejectedValue(new mocks.FakeApiError("Microsoft 365 did not accept these credentials.", ["auth-failed"]));

		const wrapper = mountEmailSettings();
		await flushPromises();

		await wrapper.get('input[aria-label="Email address"]').setValue("bot@company.org");
		await wrapper.get('input[aria-label="Password"]').setValue("wrong");
		await wrapper.get("form").trigger("submit");
		await flushPromises();

		expect(wrapper.get('[data-error="Password"]').text()).toContain("Microsoft 365 did not accept");
	});

	it("sends a test email prefilled with the admin's address, shows inline confirmation without duplicate toast, and marks stale on edit", async () => {
		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.postTest.mockResolvedValue({ ok: true, to: "admin@example.org", via: "smtp", provider: "outlook", host: "smtp.office365.com" });

		const wrapper = mountEmailSettings();
		await flushPromises();

		expect((wrapper.get('input[aria-label="Recipient"]').element as HTMLInputElement).value).toBe("admin@example.org");
		const forms = wrapper.findAll("form");
		expect(forms.length).toBe(2);
		await forms[1]!.trigger("submit");
		await flushPromises();

		expect(mocks.postTest).toHaveBeenCalledWith({
			json: {
				to: "admin@example.org",
				smtp: { provider: "outlook", fromEmail: "bot@company.org", senderName: "Acme AI" },
			},
		});
		expect(wrapper.get('[role="status"]').text()).toContain("Accepted by smtp.office365.com for admin@example.org");
		expect(mocks.toast.success).not.toHaveBeenCalled();

		// Editing a field marks the previous test result stale, and reverting restores fresh state.
		await wrapper.get('input[aria-label="Sender name"]').setValue("Updated AI");
		expect(wrapper.get('[role="status"]').text()).toContain("Settings changed since the last test");
		await wrapper.get('input[aria-label="Sender name"]').setValue("Acme AI");
		expect(wrapper.get('[role="status"]').text()).toContain("Accepted by smtp.office365.com for admin@example.org");
	});

	it("confirms before removing saved SMTP settings and warns when unsaved edits exist", async () => {
		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.deleteSmtp.mockResolvedValue(NONE);
		mocks.confirm.mockImplementation((opts) => void opts.onConfirm());

		const wrapper = mountEmailSettings();
		await flushPromises();

		await wrapper.get('input[aria-label="Sender name"]').setValue("Draft AI");
		const removeButton = wrapper.findAll("button").find((button) => button.text() === "Remove");
		expect(removeButton).toBeDefined();
		await removeButton!.trigger("click");
		await flushPromises();

		expect(mocks.confirm).toHaveBeenCalled();
		expect(mocks.confirm.mock.calls[0]?.[0]?.message).toContain("unsaved changes will also be discarded");
		expect(mocks.deleteSmtp).toHaveBeenCalled();
		expect(wrapper.get("[data-badge]").text()).toBe("Not set up");
		expect(mocks.toast.success).toHaveBeenCalledWith("Email account removed");
	});

	it("toggles Send emails from chat immediately when a sender is configured, and disables it when none is set up", async () => {
		mocks.get.mockResolvedValue(NONE);
		const unconfigured = mountEmailSettings();
		await flushPromises();
		const disabledSwitch = unconfigured.get('input[aria-label="Send emails from chat"]');
		expect(disabledSwitch.attributes("disabled")).toBeDefined();
		expect(unconfigured.text()).toContain("Configure an email sender above");

		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.putTool.mockResolvedValue({ enabled: false });
		const configured = mountEmailSettings();
		await flushPromises();
		const toggle = configured.get('input[aria-label="Send emails from chat"]');
		expect(toggle.attributes("disabled")).toBeUndefined();
		expect((toggle.element as HTMLInputElement).checked).toBe(true);

		await toggle.setValue(false);
		await flushPromises();
		expect(mocks.putTool).toHaveBeenCalledWith({ param: { name: "send_email" }, json: { enabled: false } });
		expect((toggle.element as HTMLInputElement).checked).toBe(false);
	});
	it("shows the send_email Tool's own switch, and goes back to it when a change is not saved", async () => {
		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.getTools.mockResolvedValue({ tools: [{ name: "send_email", enabled: false }] });
		mocks.putTool.mockRejectedValue(new Error("The server is down."));
		const wrapper = mountEmailSettings();
		await flushPromises();
		const toggle = wrapper.get('input[aria-label="Send emails from chat"]');
		expect((toggle.element as HTMLInputElement).checked).toBe(false);
		await toggle.setValue(true);
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("The server is down.");
		expect((wrapper.get('input[aria-label="Send emails from chat"]').element as HTMLInputElement).checked).toBe(false);
	});

	it("keeps the sender's settings when only the switch could not load, and tries again", async () => {
		mocks.get.mockResolvedValue(OUTLOOK);
		mocks.getTools.mockRejectedValueOnce(new Error("The tools are down."));
		const wrapper = mountEmailSettings();
		await flushPromises();
		expect(wrapper.find('input[aria-label="Send emails from chat"]').exists()).toBe(false);
		expect(wrapper.text()).toContain("The tools are down.");
		expect(wrapper.get("[data-badge]").text()).toBe("Configured");
		await wrapper
			.findAll("button")
			.find((button) => button.text() === "Try again")!
			.trigger("click");
		await flushPromises();
		expect(wrapper.find('input[aria-label="Send emails from chat"]').exists()).toBe(true);
	});
});
