// @vitest-environment happy-dom
import { mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import type { KeyStatus } from "../api";
import type { AutoCostTier, SettingsForm } from "../lib/settings-form";
import GeneralSettings from "./GeneralSettings.vue";

const NEW_KEY: KeyStatus = { source: "settings", unreadable: false, updatedAt: "2026-12-02T09:00:00.000Z", updatedBy: "Bo" };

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
			return () => h("button", { role: "switch", "aria-checked": String(props.modelValue), disabled: props.disabled, onClick: () => emit("update:modelValue", !props.modelValue) });
		},
	});
	const Select = defineComponent({
		props: { modelValue: String, options: Array, disabled: Boolean },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () =>
				h("input", {
					"data-select": "",
					value: props.modelValue,
					disabled: props.disabled,
					onChange: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value || undefined),
				});
		},
	});
	const TextInput = defineComponent({
		props: { modelValue: String },
		emits: ["update:modelValue"],
		setup(props, { emit }) {
			return () => h("input", { value: props.modelValue, onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value) });
		},
	});
	const Skeleton = defineComponent({ setup: () => () => h("i", { "data-skeleton": "" }) });
	const Badge = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("mark", props.label);
		},
	});
	const Avatar = defineComponent({ setup: () => () => h("b") });
	const Button = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label }, props.label);
		},
	});
	return { Avatar, Badge, Button, Combobox: Select, Select, SettingsRow, Skeleton, Switch, TextInput };
});
vi.mock("../lib/format", () => ({
	creditValue: (perUsd: number) => `$${1 / perUsd}`,
	date: (iso: string | null) => `on-date(${iso ?? "—"})`,
	resetTime: () => "5:30 AM",
}));
vi.mock("./OpenRouterKeyDialog.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			props: { open: Boolean, title: String },
			emits: ["update:open", "saved"],
			setup(props, { emit }) {
				return () =>
					h("div", { "data-key-dialog": "", "data-open": String(props.open), "data-title": props.title }, [
						h("button", { type: "button", "data-act": "saved", onClick: () => emit("saved", NEW_KEY) }),
						h("button", { type: "button", "data-act": "close", onClick: () => emit("update:open", false) }),
					]);
			},
		}),
	};
});

function makeForm(fields: Partial<SettingsForm> = {}): SettingsForm {
	const form: SettingsForm = {
		saved: {
			defaultDailyCredits: 50,
			creditsPerUsd: 1000,
			orgDailyCredits: null,
			pdfTextOnServer: true,
			compactionModel: "m1",
			titleModel: "m1",
			suggestionsModel: "m1",
			suggestionsUseChatModel: false,
			autoCostTier: "medium",
			schedulesEnabled: true,
			maxSchedulesPerUser: 10,
			timezone: "Asia/Kolkata",
			maxFileMb: 10,
			maxDocumentMb: 10,
		},
		admins: [{ id: "u/1", name: "Ana", email: "ana@example.org" }],
		openRouterKey: { source: "settings", unreadable: false, updatedAt: "2026-12-01T10:00:00.000Z", updatedBy: "Ana" },
		defaultCredits: "50",
		perUsd: "1000",
		orgCredits: "",
		maxFileMb: "10",
		maxDocumentMb: "10",
		maxFileMbError: "",
		maxDocumentMbError: "",
		isDirty: false,
		pdfTextOnServer: true,
		savingPdf: false,
		compactionModel: "m1",
		savingModel: false,
		titleModel: "m1",
		savingTitleModel: false,
		suggestionsModel: "m1",
		savingSuggestionsModel: false,
		suggestionsUseChatModel: false,
		savingSuggestionsChatModel: false,
		autoCostTier: "medium",
		savingTier: false,
		schedulesEnabled: true,
		maxSchedulesPerUser: 10,
		savingSchedules: false,
		timezone: "Asia/Kolkata",
		savingTimezone: false,
		models: [{ label: "Model 1", value: "m1" }],
		saving: false,
		loading: false,
		loadError: "",
		load: vi.fn(() => Promise.resolve()),
		defaultError: "",
		perUsdError: "",
		orgError: "",
		canSave: false,
		save: vi.fn(() => undefined),
		setPdfReading: vi.fn((_onServer: boolean) => Promise.resolve()),
		setCompactionModel: vi.fn((_model: string) => Promise.resolve()),
		setTitleModel: vi.fn((_model: string) => Promise.resolve()),
		setSuggestionsModel: vi.fn((_model: string) => Promise.resolve()),
		setSuggestionsUseChatModel: vi.fn((_on: boolean) => Promise.resolve()),
		setAutoCostTier: vi.fn((_tier: AutoCostTier) => Promise.resolve()),
		setSchedulesEnabled: vi.fn((_enabled: boolean) => Promise.resolve()),
		setMaxSchedulesPerUser: vi.fn((_max: number) => Promise.resolve()),
		setTimezone: vi.fn((_zone: string) => Promise.resolve()),
		...fields,
	};
	return reactive(form);
}

function mountWith(form: SettingsForm) {
	return mount(GeneralSettings, { props: { form }, global: { stubs: { RouterLink: RouterLinkStub } } });
}
type Wrapper = ReturnType<typeof mountWith>;

const row = (wrapper: Wrapper, title: string) => wrapper.get(`[data-row="${title}"]`);
const description = (wrapper: Wrapper, title: string) => row(wrapper, title).get("[data-description]").text();

afterEach(() => {
	vi.resetAllMocks();
});

describe("GeneralSettings", () => {
	it("says the settings could not load, and tries again", async () => {
		const form = makeForm({ loadError: "The server is down." });
		const wrapper = mountWith(form);
		expect(wrapper.get('[role="alert"]').text()).toContain("The server is down.");
		expect(wrapper.find("[data-row]").exists()).toBe(false);
		await wrapper.get('[data-button="Try again"]').trigger("click");
		expect(form.load).toHaveBeenCalled();
	});

	it("shows skeletons while it loads, keeping each description's line", () => {
		const wrapper = mountWith(makeForm({ loading: true, openRouterKey: null }));
		expect(wrapper.findAll("[data-skeleton]").length).toBeGreaterThanOrEqual(9);
		expect(wrapper.find('[role="switch"]').exists()).toBe(false);
		expect(description(wrapper, "Credits per US dollar")).toBe("");
		expect(description(wrapper, "API key")).toBe("");
		expect(wrapper.get('[aria-label="Loading admins"]').attributes("aria-busy")).toBe("true");
		expect(wrapper.get("[data-key-dialog]").attributes("data-title")).toBe("Change the OpenRouter key");
	});

	it("shows the values, the credit value, the reset time and the admins", () => {
		const wrapper = mountWith(makeForm());
		expect(description(wrapper, "Credits per US dollar")).toBe("1 credit = $0.001");
		expect(description(wrapper, "Credits start again")).toBe("5:30 AM your time");
		expect((row(wrapper, "Default daily credits").get("input").element as HTMLInputElement).value).toBe("50");
		expect(description(wrapper, "API key")).toBe("Changed by Ana on on-date(2026-12-01T10:00:00.000Z)");
		expect(row(wrapper, "API key").get("mark").text()).toBe("Configured");
		expect(row(wrapper, "API key").get("button").text()).toBe("Change");
		const link = wrapper.getComponent(RouterLinkStub);
		expect(link.props("to")).toBe("/people/u%2F1");
		expect(link.text()).toContain("ana@example.org");
	});

	it("shows the credit fields' errors once saved values exist, and types into them", async () => {
		const form = makeForm({ defaultError: "Enter a whole number, 0 or more.", perUsdError: "Enter a whole number, 1 or more.", perUsd: "0" });
		const wrapper = mountWith(form);
		expect(row(wrapper, "Default daily credits").text()).toContain("Enter a whole number, 0 or more.");
		expect(row(wrapper, "Credits per US dollar").text()).toContain("Enter a whole number, 1 or more.");
		expect(description(wrapper, "Credits per US dollar")).toBe("");

		await row(wrapper, "Default daily credits").get("input").setValue("70");
		await row(wrapper, "Credits per US dollar").get("input").setValue("2000");
		expect(form.defaultCredits).toBe("70");
		expect(form.perUsd).toBe("2000");
	});

	it("passes the time zone to the form", async () => {
		const form = makeForm();
		await row(mountWith(form), "System time zone").get("[data-select]").setValue("Europe/London");
		expect(form.setTimezone).toHaveBeenCalledWith("Europe/London");
	});

	it("shows the suggestions model only while the chat's model suggests", () => {
		expect(mountWith(makeForm()).find('[data-row="Suggestions model"]').exists()).toBe(false);
		expect(
			mountWith(makeForm({ suggestionsUseChatModel: true }))
				.find('[data-row="Suggestions model"]')
				.exists(),
		).toBe(true);
	});

	it("passes each switch and select change to the form", async () => {
		const form = makeForm();
		const wrapper = mountWith(form);
		await row(wrapper, "Read PDF text on this server").get('[role="switch"]').trigger("click");
		expect(form.setPdfReading).toHaveBeenCalledWith(false);

		await row(wrapper, "Cost level").get("[data-select]").setValue("high");
		expect(form.setAutoCostTier).toHaveBeenCalledWith("high");

		await row(wrapper, "Summary model").get("[data-select]").setValue("m2");
		expect(form.setCompactionModel).toHaveBeenCalledWith("m2");
		await row(wrapper, "Summary model").get("[data-select]").setValue("");
		expect(form.setCompactionModel).toHaveBeenLastCalledWith("");

		await row(wrapper, "Title model").get("[data-select]").setValue("m2");
		expect(form.setTitleModel).toHaveBeenCalledWith("m2");
		await row(wrapper, "Use the chat's model for suggestions").get('[role="switch"]').trigger("click");
		expect(form.setSuggestionsUseChatModel).toHaveBeenCalledWith(true);
		await row(mountWith(makeForm({ suggestionsUseChatModel: true, setSuggestionsModel: form.setSuggestionsModel })), "Suggestions model")
			.get("[data-select]")
			.setValue("m2");
		expect(form.setSuggestionsModel).toHaveBeenCalledWith("m2");

		await row(wrapper, "Allow schedules").get('[role="switch"]').trigger("click");
		expect(form.setSchedulesEnabled).toHaveBeenCalledWith(false);

		await row(wrapper, "Schedules per person").get("[data-select]").setValue("20");
		expect(form.setMaxSchedulesPerUser).toHaveBeenCalledWith(20);
	});

	it.each<[string, KeyStatus, string, string, string]>([
		["missing", { source: "none", unreadable: false, updatedAt: null, updatedBy: null }, "Replies don't work without one.", "Missing", "Add key"],
		["unreadable", { source: "settings", unreadable: true, updatedAt: null, updatedBy: null }, "BETTER_AUTH_SECRET changed. Enter the key again.", "Can't be read", "Change"],
		["from the server", { source: "environment", unreadable: false, updatedAt: null, updatedBy: null }, "Set on the server", "Configured", "Change"],
		["changed by an unknown admin", { source: "settings", unreadable: false, updatedAt: null, updatedBy: null }, "Changed by an admin on on-date(—)", "Configured", "Change"],
	])("describes a key that is %s", (_case, key, text, badge, button) => {
		const wrapper = mountWith(makeForm({ openRouterKey: key }));
		expect(description(wrapper, "API key")).toBe(text);
		expect(row(wrapper, "API key").get("mark").text()).toBe(badge);
		expect(row(wrapper, "API key").get("button").text()).toBe(button);
	});

	it("opens the key dialog, and keeps the status it saved", async () => {
		const form = makeForm({ openRouterKey: { source: "none", unreadable: false, updatedAt: null, updatedBy: null } });
		const wrapper = mountWith(form);
		expect(wrapper.get("[data-key-dialog]").attributes("data-title")).toBe("Add the OpenRouter key");
		await row(wrapper, "API key").get("button").trigger("click");
		expect(wrapper.get("[data-key-dialog]").attributes("data-open")).toBe("true");

		await wrapper.get('[data-act="close"]').trigger("click");
		expect(wrapper.get("[data-key-dialog]").attributes("data-open")).toBe("false");
		await wrapper.get('[data-act="saved"]').trigger("click");
		expect(form.openRouterKey).toEqual(NEW_KEY);
		expect(description(wrapper, "API key")).toBe("Changed by Bo on on-date(2026-12-02T09:00:00.000Z)");
	});
});
