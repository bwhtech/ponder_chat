// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MicrosoftSignIn, SignInData } from "../api";
import SignInSettings from "./SignInSettings.vue";

type Saved = Pick<SignInData, "microsoft" | "email">;
type MicrosoftPut = { json: { enabled: boolean; tenantId: string; clientId: string; signUps: string; allowedDomains: string[] } };

const mocks = vi.hoisted(() => ({
	toast: {
		success: vi.fn((_message: string) => undefined),
		error: vi.fn((_message: string) => undefined),
		info: vi.fn((_message: string) => undefined),
	},
	get: vi.fn(() => Promise.resolve<unknown>({})),
	putMicrosoft: vi.fn((_input: MicrosoftPut) => Promise.resolve<unknown>({})),
	putEmail: vi.fn((_input: { json: { enabled: boolean } }) => Promise.resolve<unknown>({})),
	/** What the Microsoft dialog's stand-in emits as saved. */
	next: { value: null as unknown },
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const SettingsRow = defineComponent({
		props: { title: String, description: String },
		setup(props, { slots }) {
			return () => h("div", { "data-row": props.title }, [h("p", { "data-description": "" }, props.description), slots.default?.()]);
		},
	});
	const Switch = defineComponent({
		props: { modelValue: Boolean, disabled: Boolean },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("button", {
					role: "switch",
					"aria-checked": String(props.modelValue),
					"data-disabled": String(props.disabled),
					onClick: () => emit("update:modelValue", !props.modelValue),
				});
		},
	});
	const Skeleton = defineComponent({ setup: () => () => h("i", { "data-skeleton": "" }) });
	const Button = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label }, props.label);
		},
	});
	return { Button, SettingsRow, Skeleton, Switch, toast: mocks.toast };
});
vi.mock("./MicrosoftSignInDialog.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { open: Boolean, turningOn: Boolean, microsoft: Object, redirectUris: Array },
			emits: ["update:open", "saved"],
			setup(props, { emit }) {
				return () =>
					h("div", { "data-dialog": "", "data-open": String(props.open), "data-turning-on": String(props.turningOn) }, [
						h("button", { "data-act": "close", onClick: () => emit("update:open", false) }),
						h("button", { "data-act": "save", onClick: () => emit("saved", mocks.next.value) }),
					]);
			},
		}),
	};
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { "sign-in": { $get: mocks.get, microsoft: { $put: mocks.putMicrosoft }, email: { $put: mocks.putEmail } } },
}));

function microsoft(fields: Partial<MicrosoftSignIn> = {}): MicrosoftSignIn {
	return {
		enabled: false,
		tenantId: "",
		clientId: "",
		signUps: "invited",
		allowedDomains: [],
		hasSecret: false,
		secretUnreadable: false,
		updatedAt: null,
		...fields,
	};
}
const WORKING = microsoft({ enabled: true, tenantId: "t", clientId: "c", hasSecret: true, allowedDomains: ["example.org"] });

function data(fields: Partial<MicrosoftSignIn> = {}, email: SignInData["email"] = { enabled: true, signedInWithMicrosoft: false }): SignInData {
	return { microsoft: microsoft(fields), email, redirectUris: ["https://ponder.example/cb"] };
}

async function mountLoaded(answer: SignInData, heading = false) {
	mocks.get.mockResolvedValueOnce(answer);
	const wrapper = mount(SignInSettings, { props: { heading } });
	await flushPromises();
	return wrapper;
}
type Wrapper = Awaited<ReturnType<typeof mountLoaded>>;

const row = (wrapper: Wrapper, title: string) => wrapper.get(`[data-row="${title}"]`);
const description = (wrapper: Wrapper, title: string) => row(wrapper, title).get("[data-description]").text();
const toggle = (wrapper: Wrapper, title: string) => row(wrapper, title).get('[role="switch"]');
const dialog = (wrapper: Wrapper) => wrapper.get("[data-dialog]");

afterEach(() => {
	vi.resetAllMocks();
});

describe("SignInSettings", () => {
	it("shows skeletons while it loads, then the switches", async () => {
		let answer: (value: unknown) => void = () => undefined;
		mocks.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const wrapper = mount(SignInSettings, { props: {} });
		expect(wrapper.findAll("[data-skeleton]")).toHaveLength(2);
		expect(description(wrapper, "Microsoft")).toBe("Microsoft 365 work accounts.");
		expect(wrapper.find("h2").exists()).toBe(false);

		answer(data());
		await flushPromises();
		expect(wrapper.findAll("[data-skeleton]")).toHaveLength(0);
		expect(description(wrapper, "Email")).toBe("A code and a link by email.");
		expect(toggle(wrapper, "Email").attributes("data-disabled")).toBe("true");
		expect(toggle(wrapper, "Microsoft").attributes("aria-checked")).toBe("false");
		expect(wrapper.find('[data-button="Configure"]').exists()).toBe(false);
	});

	it("says when it can't load, and tries again", async () => {
		mocks.get.mockRejectedValueOnce(new Error("The server is down."));
		const wrapper = mount(SignInSettings, { props: { heading: true } });
		await flushPromises();
		expect(wrapper.get('[role="alert"]').text()).toContain("The server is down.");

		mocks.get.mockResolvedValueOnce(data());
		await wrapper.get('[data-button="Try again"]').trigger("click");
		await flushPromises();
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.get("h2").text()).toBe("Sign-in");
	});

	it("opens the dialog when Microsoft has nothing to run on, and turns the switch back off when it closes", async () => {
		const wrapper = await mountLoaded(data());
		await toggle(wrapper, "Microsoft").trigger("click");
		expect(mocks.putMicrosoft).not.toHaveBeenCalled();
		expect(dialog(wrapper).attributes("data-open")).toBe("true");
		expect(dialog(wrapper).attributes("data-turning-on")).toBe("true");
		expect(toggle(wrapper, "Microsoft").attributes("aria-checked")).toBe("true");

		await dialog(wrapper).get('[data-act="close"]').trigger("click");
		expect(dialog(wrapper).attributes("data-turning-on")).toBe("false");
		expect(toggle(wrapper, "Microsoft").attributes("aria-checked")).toBe("false");
	});

	it("keeps what the dialog saved, and says when that turned email on again", async () => {
		const wrapper = await mountLoaded(data({ ...WORKING }, { enabled: false, signedInWithMicrosoft: true }));
		mocks.next.value = { microsoft: { ...WORKING, signUps: "everyone" }, email: { enabled: true, signedInWithMicrosoft: false } } satisfies Saved;
		await wrapper.get('[data-button="Configure"]').trigger("click");
		expect(dialog(wrapper).attributes("data-open")).toBe("true");
		await dialog(wrapper).get('[data-act="save"]').trigger("click");

		expect(mocks.toast.info).toHaveBeenCalledWith("Sign-in by email is on again. Sign in with Microsoft to check the change, then switch it off.");
		expect(description(wrapper, "Microsoft")).toBe("For emails of example.org. Anyone with these domains gets an account.");
		expect(description(wrapper, "Email")).toBe("A code and a link by email. To switch this off, sign in with Microsoft once.");
	});

	it("keeps a dialog save that leaves email as it was, without a note", async () => {
		const wrapper = await mountLoaded(data());
		mocks.next.value = { microsoft: WORKING, email: { enabled: true, signedInWithMicrosoft: false } } satisfies Saved;
		await dialog(wrapper).get('[data-act="save"]').trigger("click");
		expect(mocks.toast.info).not.toHaveBeenCalled();
		expect(description(wrapper, "Microsoft")).toBe("For emails of example.org. A person still needs an invite.");
	});

	it("turns Microsoft on at once when its settings are complete", async () => {
		const complete = { ...WORKING, enabled: false };
		mocks.putMicrosoft.mockResolvedValueOnce({ microsoft: WORKING, email: { enabled: true, signedInWithMicrosoft: false } } satisfies Saved);
		const wrapper = await mountLoaded(data(complete));
		await toggle(wrapper, "Microsoft").trigger("click");
		await flushPromises();
		expect(mocks.putMicrosoft).toHaveBeenCalledWith({
			json: { enabled: true, tenantId: "t", clientId: "c", signUps: "invited", allowedDomains: ["example.org"] },
		});
		expect(mocks.toast.success).toHaveBeenCalledWith("People can sign in with Microsoft");
		expect(toggle(wrapper, "Microsoft").attributes("aria-checked")).toBe("true");
	});

	it("turns Microsoft off, and says when that turned email on again", async () => {
		mocks.putMicrosoft.mockResolvedValueOnce({ microsoft: { ...WORKING, enabled: false }, email: { enabled: true, signedInWithMicrosoft: false } } satisfies Saved);
		const wrapper = await mountLoaded(data(WORKING, { enabled: false, signedInWithMicrosoft: true }));
		expect(description(wrapper, "Email")).toBe("Off. People sign in with Microsoft only.");
		await toggle(wrapper, "Microsoft").trigger("click");
		await flushPromises();
		expect(mocks.putMicrosoft.mock.calls[0]?.[0].json.enabled).toBe(false);
		expect(mocks.toast.success).toHaveBeenCalledWith("Microsoft is off. Sign-in by email is on again.");
	});

	it("turns Microsoft off while email stays on", async () => {
		mocks.putMicrosoft.mockResolvedValueOnce({ microsoft: { ...WORKING, enabled: false }, email: { enabled: true, signedInWithMicrosoft: false } } satisfies Saved);
		const wrapper = await mountLoaded(data(WORKING));
		await toggle(wrapper, "Microsoft").trigger("click");
		await flushPromises();
		expect(mocks.toast.success).toHaveBeenCalledWith("Sign-in with Microsoft is off");
	});

	it("toasts when Microsoft can't change", async () => {
		mocks.putMicrosoft.mockRejectedValueOnce(new Error("Sign-in with Microsoft could not be changed. Try again."));
		const wrapper = await mountLoaded(data(WORKING));
		await toggle(wrapper, "Microsoft").trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("Sign-in with Microsoft could not be changed. Try again.");
		expect(toggle(wrapper, "Microsoft").attributes("data-disabled")).toBe("false");
	});

	it("says when the client secret can't be read", async () => {
		const wrapper = await mountLoaded(data({ ...WORKING, secretUnreadable: true }));
		expect(description(wrapper, "Microsoft")).toBe("The client secret can't be read, because BETTER_AUTH_SECRET changed. Configure it again.");
	});

	it("turns email off and on once Microsoft works for this admin", async () => {
		const wrapper = await mountLoaded(data(WORKING, { enabled: true, signedInWithMicrosoft: true }));
		expect(toggle(wrapper, "Email").attributes("data-disabled")).toBe("false");

		mocks.putEmail.mockResolvedValueOnce({ email: { enabled: false, signedInWithMicrosoft: true } });
		await toggle(wrapper, "Email").trigger("click");
		await flushPromises();
		expect(mocks.putEmail).toHaveBeenCalledWith({ json: { enabled: false } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Sign-in by email is off");

		mocks.putEmail.mockResolvedValueOnce({ email: { enabled: true, signedInWithMicrosoft: true } });
		await toggle(wrapper, "Email").trigger("click");
		await flushPromises();
		expect(mocks.putEmail).toHaveBeenLastCalledWith({ json: { enabled: true } });
		expect(mocks.toast.success).toHaveBeenLastCalledWith("People can sign in by email");
	});

	it("toasts when email can't change", async () => {
		mocks.putEmail.mockRejectedValueOnce(new Error("Sign-in by email could not be changed. Try again."));
		const wrapper = await mountLoaded(data(WORKING, { enabled: true, signedInWithMicrosoft: true }));
		await toggle(wrapper, "Email").trigger("click");
		await flushPromises();
		expect(mocks.toast.error).toHaveBeenCalledWith("Sign-in by email could not be changed. Try again.");
	});

	it("ignores a second change of a switch while the first saves", async () => {
		let microsoftDone: (value: unknown) => void = () => undefined;
		let emailDone: (value: unknown) => void = () => undefined;
		mocks.putMicrosoft.mockReturnValueOnce(new Promise((resolve) => (microsoftDone = resolve)));
		mocks.putEmail.mockReturnValueOnce(new Promise((resolve) => (emailDone = resolve)));
		const wrapper = await mountLoaded(data(WORKING, { enabled: true, signedInWithMicrosoft: true }));

		await toggle(wrapper, "Microsoft").trigger("click");
		expect(toggle(wrapper, "Microsoft").attributes("data-disabled")).toBe("true");
		await toggle(wrapper, "Microsoft").trigger("click");
		await toggle(wrapper, "Email").trigger("click");
		await toggle(wrapper, "Email").trigger("click");
		expect(mocks.putMicrosoft).toHaveBeenCalledTimes(1);
		expect(mocks.putEmail).toHaveBeenCalledTimes(1);

		microsoftDone({ microsoft: { ...WORKING, enabled: false }, email: { enabled: true, signedInWithMicrosoft: true } } satisfies Saved);
		emailDone({ email: { enabled: false, signedInWithMicrosoft: true } });
		await flushPromises();
		expect(toggle(wrapper, "Microsoft").attributes("data-disabled")).toBe("false");
	});
});
