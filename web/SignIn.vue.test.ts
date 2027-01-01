// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

const { sendSignInLink, signInWithCode, signInWithMicrosoft, loadSignInProviders, uiStubs } = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { type: { type: String, default: "button" }, variant: String, size: String, loading: Boolean, disabled: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h(
					"button",
					{
						...attrs,
						type: props.type,
						disabled: props.disabled,
						"data-loading": String(Boolean(props.loading)),
						onClick: (event: MouseEvent) => emit("click", event),
					},
					[slots.prefix?.(), slots.default?.()],
				),
	});
	const Alert = vue.defineComponent({
		name: "Alert",
		props: { theme: String, title: String, description: String },
		setup: (props) => () => vue.h("div", { role: "alert" }, `${props.title ?? ""} ${props.description ?? ""}`),
	});
	const FormControl = vue.defineComponent({
		name: "FormControl",
		props: { modelValue: { type: String, default: "" }, type: { type: String, default: "text" }, error: String, inputmode: String },
		emits: ["update:modelValue"],
		setup(props, { emit, attrs, expose }) {
			const inputEl = vue.ref<HTMLInputElement | null>(null);
			expose({ focus: () => inputEl.value?.focus() });
			return () =>
				vue.h("div", [
					vue.h("input", {
						...attrs,
						ref: inputEl,
						type: props.type,
						inputmode: props.inputmode,
						value: props.modelValue,
						onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value),
					}),
					props.error ? vue.h("p", { "data-slot": "field-error" }, props.error) : null,
				]);
		},
	});
	return {
		sendSignInLink: vi.fn<(email: string) => Promise<void>>(),
		signInWithCode: vi.fn<(email: string, code: string, stillWanted?: () => boolean) => Promise<void>>(),
		signInWithMicrosoft: vi.fn<() => Promise<void>>(),
		loadSignInProviders: vi.fn<() => Promise<void>>(() => Promise.resolve()),
		uiStubs: { Alert, Button, FormControl },
	};
});

vi.mock("frappe-ui", () => uiStubs);

vi.mock("./account", () => ({
	sendSignInLink,
	signInWithCode,
	signInWithMicrosoft,
}));

vi.mock("./sign-in-providers", async () => {
	const { reactive } = await import("vue");
	return {
		signInWith: reactive({ microsoft: false, email: true }),
		loadSignInProviders,
	};
});

import SignIn from "./SignIn.vue";
import { signInWith } from "./sign-in-providers";

function setUrl(path: string) {
	history.replaceState(null, "", path);
}

describe("SignIn", () => {
	beforeEach(() => {
		setUrl("/");
		signInWith.microsoft = false;
		signInWith.email = true;
		sendSignInLink.mockReset().mockResolvedValue(undefined);
		signInWithCode.mockReset().mockResolvedValue(undefined);
		signInWithMicrosoft.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		setUrl("/");
		document.body.innerHTML = "";
	});

	it("shows URL link errors once and cleans the URL", () => {
		setUrl("/?error=NOT_INVITED&error_description=nope");
		const known = mount(SignIn);
		expect(known.text()).toContain("This email is not invited to Ponder Chat.");
		expect(location.search).toBe("");
		known.unmount();

		setUrl("/?sign-in=failed&with=microsoft");
		const msFail = mount(SignIn);
		expect(msFail.text()).toContain("The Microsoft sign-in did not finish.");
		expect(location.search).toBe("");
		msFail.unmount();

		setUrl("/?sign-in=failed");
		const linkFail = mount(SignIn);
		expect(linkFail.text()).toContain("That link has expired or was already used.");
		linkFail.unmount();
	});

	it("handles Microsoft sign-in, double-click guard, errors, and bfcache pageshow reset", async () => {
		signInWith.microsoft = true;
		signInWith.email = true;

		let resolveMs!: () => void;
		signInWithMicrosoft.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveMs = resolve;
				}),
		);

		const wrapper = mount(SignIn);
		expect(wrapper.text()).toContain("Use your Microsoft work account, or get a code and a link by email.");

		const msButton = wrapper.get("[data-slot='sign-in-microsoft']");
		await msButton.trigger("click");
		// Second click while leaving is ignored.
		await msButton.trigger("click");
		expect(signInWithMicrosoft).toHaveBeenCalledTimes(1);

		// Non-persisted pageshow keeps leaving true; persisted resets it.
		window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
		await msButton.trigger("click");
		expect(signInWithMicrosoft).toHaveBeenCalledTimes(1);

		window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
		resolveMs();
		await flushPromises();

		// Error rejection shows error alert and clears leaving.
		signInWithMicrosoft.mockRejectedValueOnce(new Error("Microsoft unavailable"));
		await msButton.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Microsoft unavailable");

		// Non-Error rejection converts to string.
		signInWithMicrosoft.mockRejectedValueOnce("plain failure");
		await msButton.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("plain failure");

		wrapper.unmount();
	});

	it("shows microsoft-only copy when email sign-in is disabled", () => {
		signInWith.microsoft = true;
		signInWith.email = false;
		const wrapper = mount(SignIn);
		expect(wrapper.text()).toContain("Use your Microsoft work account.");
		expect(wrapper.find("form").exists()).toBe(false);
		wrapper.unmount();
	});

	it("validates email, handles send errors, checks code, and supports Use another email", async () => {
		const wrapper = mount(SignIn, { attachTo: document.body });

		// Empty email shows validation error.
		await wrapper.get("form").trigger("submit");
		expect(wrapper.text()).toContain("Enter your email address.");
		expect(sendSignInLink).not.toHaveBeenCalled();

		// Failed send shows alert.
		sendSignInLink.mockRejectedValueOnce(new Error("SMTP down"));
		await wrapper.get("input[type='email']").setValue("alice@example.com");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(wrapper.text()).toContain("SMTP down");

		// Duplicate submit while sending is ignored.
		let resolveSend!: () => void;
		sendSignInLink.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveSend = resolve;
				}),
		);
		await wrapper.get("form").trigger("submit");
		await wrapper.get("form").trigger("submit");
		expect(sendSignInLink).toHaveBeenCalledTimes(2);
		resolveSend();
		await flushPromises();
		await nextTick();

		// Now on code entry view.
		expect(wrapper.text()).toContain("alice@example.com");

		// Non-digits are stripped and short code does not submit.
		const codeInput = wrapper.get("input[inputmode='numeric']");
		await codeInput.setValue("12a3");
		await nextTick();
		expect((codeInput.element as HTMLInputElement).value).toBe("123");
		await wrapper.get("form").trigger("submit");
		expect(signInWithCode).not.toHaveBeenCalled();

		// 6-digit code error displays codeError.
		signInWithCode.mockRejectedValueOnce(new Error("Wrong code"));
		await codeInput.setValue("123 456 78");
		await nextTick();
		expect((codeInput.element as HTMLInputElement).value).toBe("123456");
		await wrapper.get("form").trigger("submit");
		await flushPromises();
		expect(signInWithCode).toHaveBeenCalledWith("alice@example.com", "123456", expect.any(Function));
		expect(wrapper.text()).toContain("Wrong code");

		// In-flight code check cancelled when user clicks "Use another email".
		let rejectCode!: (err: Error) => void;
		let stillWantedFn: (() => boolean) | undefined;
		signInWithCode.mockImplementationOnce((_email, _code, stillWanted) => {
			stillWantedFn = stillWanted;
			return new Promise<void>((_resolve, reject) => {
				rejectCode = reject;
			});
		});
		await wrapper.get("form").trigger("submit");
		expect(stillWantedFn?.()).toBe(true);

		const anotherEmailBtn = wrapper.findAll("button").find((btn) => btn.text().includes("Use another email"));
		await anotherEmailBtn?.trigger("click");
		expect(stillWantedFn?.()).toBe(false);
		expect(wrapper.find("input[type='email']").exists()).toBe(true);

		// Late rejection from cancelled attempt is ignored.
		rejectCode(new Error("late failure"));
		await flushPromises();

		wrapper.unmount();
	});

	it("shows contextual copy when signing in to complete an OAuth authorization", () => {
		setUrl("/?client_id=c1&sig=s1&exp=999");
		const wrapper = mount(SignIn);
		expect(wrapper.text()).toContain("Sign in to review and approve your app connection.");
		wrapper.unmount();
	});
});
