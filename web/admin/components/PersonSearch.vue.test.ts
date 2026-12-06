// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import PersonSearch from "./PersonSearch.vue";

type Option = { label: string; value: string; description: string };

const mocks = vi.hoisted(() => ({
	get: vi.fn((_input: { query: { q: string } }) => Promise.resolve<unknown>({ people: [] })),
	cancel: vi.fn(() => undefined),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const Combobox = defineComponent({
		props: { modelValue: String, query: String, options: Array, loading: Boolean, emptyText: String, placeholder: String },
		emits: ["update:modelValue", "update:query", "update:open"],
		setup(props, { emit }) {
			return () =>
				h("div", { "data-loading": String(props.loading), "data-empty": props.emptyText }, [
					h("input", { value: props.query, onInput: (event: Event) => emit("update:query", (event.target as HTMLInputElement).value) }),
					...(props.options as Option[]).map((option) =>
						h("button", { type: "button", "data-option": option.value, onClick: () => emit("update:modelValue", option.value) }, `${option.label} <${option.description}>`),
					),
					h("button", { type: "button", "data-act": "pick-unknown", onClick: () => emit("update:modelValue", "nobody") }),
					h("button", { type: "button", "data-act": "open", onClick: () => emit("update:open", true) }),
					h("button", { type: "button", "data-act": "close", onClick: () => emit("update:open", false) }),
				]);
		},
	});
	// At once, so a typed query searches without a timer.
	const debounce = (run: (text: string) => void) => Object.assign((text: string) => run(text), { cancel: mocks.cancel });
	return { Combobox, debounce };
});
vi.mock("../../api", () => ({ client: { api: { people: { $get: mocks.get } } } }));
vi.mock("../api", () => ({ unwrap: (call: Promise<unknown>) => call }));

const ANA = { id: "u1", name: "Ana", email: "ana@example.org" };
const BO = { id: "u2", name: "", email: "bo@example.org" };

function mountSearch(exclude: string[] = []) {
	return mount(PersonSearch, { props: { exclude, placeholder: "Search people" } });
}
type Wrapper = ReturnType<typeof mountSearch>;

const optionIds = (wrapper: Wrapper) => wrapper.findAll("[data-option]").map((option) => option.attributes("data-option"));

afterEach(() => {
	vi.resetAllMocks();
});

describe("PersonSearch", () => {
	it("searches from the first people when it opens, without the excluded ones", async () => {
		let answer: (value: unknown) => void = () => undefined;
		mocks.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const wrapper = mountSearch(["u1"]);
		await wrapper.get('[data-act="open"]').trigger("click");
		expect(wrapper.get("[data-loading]").attributes("data-loading")).toBe("true");
		answer({ people: [ANA, BO] });
		await flushPromises();
		expect(mocks.get).toHaveBeenCalledWith({ query: { q: "" } });
		expect(optionIds(wrapper)).toEqual(["u2"]);
		expect(wrapper.get("[data-option]").text()).toContain("<bo@example.org>");
		expect(wrapper.get("[data-loading]").attributes("data-empty")).toBe("Nobody else to add");

		await wrapper.get('[data-act="close"]').trigger("click");
		expect(mocks.get).toHaveBeenCalledTimes(1);
	});

	it("searches what is typed, and says when nobody matches", async () => {
		mocks.get.mockResolvedValue({ people: [] });
		const wrapper = mountSearch();
		await wrapper.get("input").setValue("  zed ");
		await flushPromises();
		expect(mocks.get).toHaveBeenLastCalledWith({ query: { q: "zed" } });
		expect(wrapper.get("[data-loading]").attributes("data-empty")).toBe("Nobody matches");
	});

	it("emits the person picked and empties the field, and ignores an unknown pick", async () => {
		mocks.get.mockResolvedValueOnce({ people: [ANA] });
		const wrapper = mountSearch();
		await wrapper.get('[data-act="open"]').trigger("click");
		await flushPromises();

		await wrapper.get('[data-act="pick-unknown"]').trigger("click");
		expect(wrapper.emitted("pick")).toBeUndefined();

		await wrapper.get('[data-option="u1"]').trigger("click");
		expect(wrapper.emitted("pick")).toEqual([[ANA]]);
		expect((wrapper.get("input").element as HTMLInputElement).value).toBe("");
	});

	it("says when people can't load", async () => {
		mocks.get.mockRejectedValueOnce(new Error("People could not load."));
		const wrapper = mountSearch();
		await wrapper.get('[data-act="open"]').trigger("click");
		await flushPromises();
		expect(wrapper.get("[data-loading]").attributes("data-empty")).toBe("People could not load.");
		expect(wrapper.get("[data-loading]").attributes("data-loading")).toBe("false");
	});

	it("drops a slower answer to an older query", async () => {
		let older: (value: unknown) => void = () => undefined;
		mocks.get.mockReturnValueOnce(new Promise((resolve) => (older = resolve)));
		mocks.get.mockResolvedValueOnce({ people: [BO] });
		const wrapper = mountSearch();
		await wrapper.get("input").setValue("a");
		await wrapper.get("input").setValue("b");
		await flushPromises();
		older({ people: [ANA] });
		await flushPromises();
		expect(optionIds(wrapper)).toEqual(["u2"]);
	});

	it("cancels a waiting search when it goes", () => {
		mountSearch().unmount();
		expect(mocks.cancel).toHaveBeenCalled();
	});
});
