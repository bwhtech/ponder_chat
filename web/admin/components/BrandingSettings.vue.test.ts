// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logos, setLogos } from "../../brand";
import BrandingSettings from "./BrandingSettings.vue";

const mocks = vi.hoisted(() => ({
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
	fetch: vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response("{}"))),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const SettingsRow = defineComponent({
		props: { title: String, description: String },
		setup(props, { slots }) {
			return () => h("div", { "data-row": props.title }, [h("p", { "data-description": "" }, props.description), slots.default?.()]);
		},
	});
	const Button = defineComponent({
		props: { label: String, disabled: Boolean, loading: Boolean },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label, disabled: props.disabled, "data-loading": String(props.loading) }, props.label);
		},
	});
	return { Button, SettingsRow, toast: mocks.toast };
});
vi.mock("../../dates", () => ({ when: (iso: string) => `at ${iso}` }));

const SET = Date.UTC(2026, 11, 1);
const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
	setLogos({ light: null, dark: null });
	vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

type Wrapper = ReturnType<typeof mount<typeof BrandingSettings>>;
const row = (wrapper: Wrapper, title: string) => wrapper.get(`[data-row="${title}"]`);

async function chooseFile(wrapper: Wrapper, title: string, files: File[]) {
	const input = row(wrapper, title).get('input[type="file"]');
	Object.defineProperty(input.element, "files", { value: files, configurable: true });
	await input.trigger("change");
	await flushPromises();
}

describe("BrandingSettings", () => {
	it("shows Ponder's logo, with Upload and no Remove, when none is set", () => {
		const wrapper = mount(BrandingSettings);
		expect(row(wrapper, "Light mode").get("[data-description]").text()).toBe("");
		expect(row(wrapper, "Dark mode").get("[data-description]").text()).toBe("");
		expect(wrapper.get('[data-testid="logo-preview-light"] img').attributes("src")).toBe("/logo-light.svg");
		expect(wrapper.findAll('[data-button="Upload"]')).toHaveLength(2);
		expect(wrapper.find('[data-button="Remove"]').exists()).toBe(false);
		expect(row(wrapper, "Light mode").get("input").attributes("aria-label")).toBe("Logo for light mode");
	});

	it("says when each logo was set, and that dark mode uses the light one", () => {
		setLogos({ light: SET, dark: null });
		const wrapper = mount(BrandingSettings);
		expect(row(wrapper, "Light mode").get("[data-description]").text()).toBe(`Set at ${new Date(SET).toISOString()}`);
		expect(row(wrapper, "Dark mode").get("[data-description]").text()).toBe("Uses the light-mode logo");
		expect(row(wrapper, "Light mode").find('[data-button="Replace"]').exists()).toBe(true);
		expect(row(wrapper, "Light mode").find('[data-button="Remove"]').exists()).toBe(true);
	});

	it("opens the file picker on Upload", async () => {
		const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
		const wrapper = mount(BrandingSettings);
		await row(wrapper, "Dark mode").get('[data-button="Upload"]').trigger("click");
		expect(click).toHaveBeenCalledTimes(1);
		click.mockRestore();
	});

	it("uploads a logo, and shows it", async () => {
		mocks.fetch.mockReturnValueOnce(answer(200, { logos: { light: SET, dark: null } }));
		const wrapper = mount(BrandingSettings);
		await chooseFile(wrapper, "Light mode", [new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })]);

		const [url, init] = mocks.fetch.mock.calls[0]!;
		expect(url).toBe("/api/admin/branding/logo/light");
		expect(init.method).toBe("PUT");
		expect(init.body).toBeInstanceOf(FormData);
		expect(logos.light).toBe(SET);
		expect(mocks.toast.success).toHaveBeenCalledWith("Logo saved");
		expect(row(wrapper, "Light mode").get('[data-button="Replace"]').attributes("disabled")).toBeUndefined();
	});

	it("does nothing without a file, and refuses one over 1 MB", async () => {
		const wrapper = mount(BrandingSettings);
		await chooseFile(wrapper, "Light mode", []);
		await chooseFile(wrapper, "Light mode", [new File([new Uint8Array(1024 * 1024 + 1)], "big.png", { type: "image/png" })]);
		expect(mocks.fetch).not.toHaveBeenCalled();
		expect(mocks.toast.error).toHaveBeenCalledWith("The logo is larger than 1 MB.");
	});

	it("removes each logo, and says what shows instead", async () => {
		setLogos({ light: SET, dark: SET });
		mocks.fetch.mockReturnValueOnce(answer(200, { logos: { light: SET, dark: null } }));
		const wrapper = mount(BrandingSettings);
		await row(wrapper, "Dark mode").get('[data-button="Remove"]').trigger("click");
		await flushPromises();
		expect(mocks.fetch).toHaveBeenCalledWith("/api/admin/branding/logo/dark", { method: "DELETE" });
		expect(mocks.toast.success).toHaveBeenCalledWith("Dark mode uses the light-mode logo");

		mocks.fetch.mockReturnValueOnce(answer(200, { logos: { light: null, dark: null } }));
		await row(wrapper, "Light mode").get('[data-button="Remove"]').trigger("click");
		await flushPromises();
		expect(mocks.toast.success).toHaveBeenLastCalledWith("Back to Ponder's logo");
		expect(wrapper.find('[data-button="Remove"]').exists()).toBe(false);
	});

	it("toasts the server's refusal, or a plain failure", async () => {
		setLogos({ light: SET, dark: null });
		const wrapper = mount(BrandingSettings);
		const remove = () => row(wrapper, "Light mode").get('[data-button="Remove"]').trigger("click").then(flushPromises);

		mocks.fetch.mockReturnValueOnce(answer(400, { error: "Only images." }));
		await remove();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("Only images.");

		mocks.fetch.mockReturnValueOnce(Promise.resolve(new Response("not json", { status: 502 })));
		await remove();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("The logo could not be saved. Try again.");

		mocks.fetch.mockReturnValueOnce(answer(200, { logos: "wrong" }));
		await remove();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("The logo could not be saved. Try again.");

		mocks.fetch.mockReturnValueOnce(Promise.reject(new TypeError("Failed to fetch")));
		await remove();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("The logo could not be saved. Try again.");

		mocks.fetch.mockReturnValueOnce(Promise.reject(new Error("Network changed")));
		await remove();
		expect(mocks.toast.error).toHaveBeenLastCalledWith("Network changed");

		expect(logos.light).toBe(SET);
		expect(mocks.toast.success).not.toHaveBeenCalled();
	});
});
