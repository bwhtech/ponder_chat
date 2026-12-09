// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api";
import type { MicrosoftSignIn, SignInData } from "../api";
import MicrosoftSignInForm from "./MicrosoftSignInForm.vue";

type Saved = Pick<SignInData, "microsoft" | "email">;

const mocks = vi.hoisted(() => ({
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
	put: vi.fn((_input: { json: Record<string, unknown> }) => Promise.resolve<unknown>({})),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const field = defineComponent({
		props: { modelValue: { type: String, default: "" }, label: String, error: String, description: String },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("label", { "data-label": props.label }, [
					h("input", { value: props.modelValue, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) }),
					props.description ? h("small", props.description) : null,
					props.error ? h("em", props.error) : null,
				]);
		},
	});
	const Button = defineComponent({
		props: { label: String, type: { type: String, default: "button" }, loading: Boolean },
		setup(props) {
			return () => h("button", { type: props.type, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, FormControl: field, Password: field, toast: mocks.toast };
});
vi.mock("../api", async () => ({
	ApiError: (await import("../../api")).ApiError,
	unwrap: (call: Promise<unknown>) => call,
	admin: { "sign-in": { microsoft: { $put: mocks.put } } },
}));

function settings(fields: Partial<MicrosoftSignIn> = {}): MicrosoftSignIn {
	return {
		enabled: false,
		tenantId: "tenant-1",
		clientId: "client-1",
		signUps: "invited",
		allowedDomains: ["example.org", "example.com"],
		hasSecret: false,
		secretUnreadable: false,
		updatedAt: null,
		...fields,
	};
}

const SAVED: Saved = { microsoft: settings({ enabled: true, hasSecret: true }), email: { enabled: true, signedInWithMicrosoft: false } };

function mountForm(fields: Partial<MicrosoftSignIn> = {}, turningOn = false, redirectUris = ["https://ponder.example/api/auth/callback/microsoft"]) {
	return mount(MicrosoftSignInForm, { props: { microsoft: settings(fields), redirectUris, turningOn } });
}

const input = (wrapper: ReturnType<typeof mountForm>, label: string) => wrapper.get(`[data-label="${label}"] input`);

afterEach(() => {
	vi.resetAllMocks();
});

describe("MicrosoftSignInForm", () => {
	it("starts from the saved settings, with the secret empty, and one redirect URI", () => {
		const wrapper = mountForm();
		expect((input(wrapper, "Directory (tenant) ID").element as HTMLInputElement).value).toBe("tenant-1");
		expect((input(wrapper, "Application (client) ID").element as HTMLInputElement).value).toBe("client-1");
		expect((input(wrapper, "Client secret").element as HTMLInputElement).value).toBe("");
		expect((input(wrapper, "Email domains").element as HTMLInputElement).value).toBe("example.org, example.com");
		expect((input(wrapper, "New accounts").element as HTMLInputElement).value).toBe("invited");
		expect(wrapper.text()).toContain("Add this redirect URI");
		expect(wrapper.text()).toContain("Its Value, not its ID.");
		expect(wrapper.get('[data-slot="redirect-uri"]').text()).toBe("https://ponder.example/api/auth/callback/microsoft");
		expect(wrapper.get('button[type="submit"]').text()).toBe("Save");
	});

	it("says when the saved secret stays, or can't be read, and lists several redirect URIs", () => {
		expect(mountForm({ hasSecret: true }).text()).toContain("Saved. Leave empty to keep it.");
		const unreadable = mountForm({ hasSecret: true, secretUnreadable: true }, true, ["https://a.example/cb", "https://b.example/cb"]);
		expect(unreadable.text()).toContain("The saved secret can't be read. Enter it again.");
		expect(unreadable.text()).toContain("Add these redirect URIs");
		expect(unreadable.findAll('[data-slot="redirect-uri"]')).toHaveLength(2);
		expect(unreadable.get('button[type="submit"]').text()).toBe("Turn on");
	});

	it("copies a redirect URI", async () => {
		const writeText = vi.fn((_text: string) => Promise.resolve());
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		const wrapper = mountForm();
		await wrapper.get('button[aria-label="Copy the redirect URI"]').trigger("click");
		expect(writeText).toHaveBeenCalledWith("https://ponder.example/api/auth/callback/microsoft");
		expect(mocks.toast.success).toHaveBeenCalledWith("Copied the redirect URI");
	});

	it("saves the typed values, with the trimmed secret and the domains as a list, and turns Microsoft on", async () => {
		let answer: (value: unknown) => void = () => undefined;
		mocks.put.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const wrapper = mountForm({}, true);
		await input(wrapper, "Application (client) ID").setValue("client-2");
		await input(wrapper, "Client secret").setValue("  s3cret  ");
		await input(wrapper, "Email domains").setValue("a.org; b.org  c.org,,");
		await input(wrapper, "New accounts").setValue("everyone");
		await wrapper.get("form").trigger("submit");
		expect(wrapper.get('button[type="submit"]').text()).toBe("Checking with Microsoft");
		// A second submit while the first is checking does nothing.
		await wrapper.get("form").trigger("submit");
		answer(SAVED);
		await flushPromises();

		expect(mocks.put).toHaveBeenCalledTimes(1);
		expect(mocks.put.mock.calls[0]?.[0].json).toEqual({
			enabled: true,
			tenantId: "tenant-1",
			clientId: "client-2",
			signUps: "everyone",
			allowedDomains: ["a.org", "b.org", "c.org"],
			clientSecret: "s3cret",
		});
		expect(wrapper.emitted("saved")).toEqual([[SAVED]]);
		expect(mocks.toast.success).toHaveBeenCalledWith("Microsoft accepted the settings. People can sign in with it.");
		expect(wrapper.get('button[type="submit"]').text()).toBe("Turn on");
	});

	it("leaves the saved secret out when the field is empty", async () => {
		mocks.put.mockResolvedValueOnce(SAVED);
		const wrapper = mountForm({ hasSecret: true });
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.put.mock.calls[0]?.[0].json).not.toHaveProperty("clientSecret");
		expect(mocks.toast.success).toHaveBeenCalledWith("Microsoft accepted the settings");
	});

	it("shows the server's problem under its field, and clears it when a field changes", async () => {
		mocks.put.mockRejectedValueOnce(new ApiError("The tenant is not known to Microsoft.", 400, ["tenant-unknown"]));
		const wrapper = mountForm();
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get('[data-label="Directory (tenant) ID"] em').text()).toBe("The tenant is not known to Microsoft.");
		expect(mocks.toast.error).not.toHaveBeenCalled();
		expect(wrapper.emitted("saved")).toBeUndefined();

		await input(wrapper, "Directory (tenant) ID").setValue("tenant-2");
		expect(wrapper.find('[data-label="Directory (tenant) ID"] em').exists()).toBe(false);
	});

	it.each([
		["client-secret-wrong", "Client secret"],
		["client-id-format", "Application (client) ID"],
		["domain-format", "Email domains"],
	])("puts the %s problem under %s", async (problem, label) => {
		mocks.put.mockRejectedValueOnce(new ApiError("Wrong", 400, [problem]));
		const wrapper = mountForm();
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.get(`[data-label="${label}"] em`).text()).toBe("Wrong");
	});

	it("toasts a failure that is about no field", async () => {
		mocks.put.mockRejectedValueOnce(new ApiError("The sign-in settings could not be saved. Try again.", 500));
		const wrapper = mountForm();
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("The sign-in settings could not be saved. Try again.");
		expect(wrapper.findAll("em")).toHaveLength(0);

		mocks.put.mockRejectedValueOnce(new Error("Failed to fetch"));
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("Failed to fetch");
	});

	it("emits cancel", async () => {
		const wrapper = mountForm();
		await wrapper.get('button[type="button"]:not([aria-label])').trigger("click");
		expect(wrapper.emitted("cancel")).toHaveLength(1);
	});
});
