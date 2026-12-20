// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, type Slots, type VNode } from "vue";
import { AUTO_MODEL_ID } from "../../shared/auto-model";
import { dialog } from "../dialogs";
import { defaultModel, loadModels, models } from "../models";
import { leaveGuard, leaving, settings } from "../settings/state";
import { toast } from "../toasts";
import { workspaces, type WorkspaceSummary } from "../workspaces/store";
import { createSchedule, deleteSchedule, loadScheduleRuns, savedTimezone, schedules, updateSchedule, type ScheduleInput, type ScheduleRunView, type ScheduleView } from "./api";
import { runNow } from "./run-now";
import SchedulePage from "./SchedulePage.vue";

/**
 * Settings, one schedule's page, with frappe-ui's primitives as plain elements: a field is
 * an <input> whose value is the JSON of its model (set it with `setField`), a Button is a
 * <button>, a Dropdown's options and an Alert's actions are buttons. The API, the dialogs,
 * the toasts and Run now are mocks; the prompt's editor is a <textarea>.
 */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	type Fn = (...args: unknown[]) => unknown;
	const isFn = (value: unknown): value is Fn => typeof value === "function";
	const call = (fn: unknown, ...args: unknown[]) => (isFn(fn) ? fn(...args) : undefined);
	const labelOf = (attrs: Record<string, unknown>) => String(attrs.label ?? attrs["aria-label"] ?? attrs.placeholder ?? attrs.title ?? attrs.icon ?? "");
	const isOn = (value: unknown) => value === true || value === "";
	const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
	const allSlots = (slots: Slots): VNode[] => Object.values(slots).flatMap((slot) => (slot ? slot() : []));
	const actionButton = (value: unknown, slot: string) =>
		typeof value === "object" && value !== null && "label" in value && "onClick" in value
			? h("button", { type: "button", "data-action": slot, onClick: () => call(value.onClick) }, String(value.label))
			: null;

	const plain = (name: string) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () => h("div", { "data-stub": name, "data-label": labelOf(attrs) }, allSlots(slots));
			},
		});
	const field = (name: string) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () =>
					h("span", { "data-stub": name, "data-label": labelOf(attrs), "data-options": JSON.stringify(attrs.options ?? null) }, [
						h("input", {
							value: JSON.stringify(attrs.modelValue ?? null),
							disabled: isOn(attrs.disabled),
							onInput: (event: Event) => {
								if (!(event.target instanceof HTMLInputElement)) return;
								const value: unknown = JSON.parse(event.target.value);
								call(attrs["onUpdate:modelValue"], value);
							},
						}),
					]);
			},
		});
	return {
		Skeleton: plain("Skeleton"),
		ScrollArea: plain("ScrollArea"),
		Checkbox: field("Checkbox"),
		Combobox: field("Combobox"),
		FormControl: field("FormControl"),
		Select: field("Select"),
		Button: defineComponent({
			name: "Button",
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h(
						"button",
						{
							type: "button",
							"data-stub": "Button",
							"data-label": labelOf(attrs),
							"data-loading": String(isOn(attrs.loading)),
							"aria-pressed": attrs["aria-pressed"] === undefined ? undefined : String(attrs["aria-pressed"]),
							title: typeof attrs.title === "string" ? attrs.title : undefined,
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
					h("div", { "data-stub": "Alert" }, [
						h("p", String(attrs.title ?? "")),
						h("p", { "data-slot": "description" }, String(attrs.description ?? "")),
						actionButton(attrs["primary-action"], "primary"),
						actionButton(attrs["secondary-action"], "secondary"),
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
	};
});

vi.mock("../MarkdownEditor.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		default: defineComponent({
			name: "MarkdownEditor",
			props: { modelValue: { type: String, required: true }, invalid: Boolean },
			emits: ["update:modelValue"],
			setup(props, { emit }) {
				return () =>
					h("textarea", {
						"data-stub": "MarkdownEditor",
						"data-invalid": String(props.invalid),
						value: props.modelValue,
						onInput: (event: Event) => event.target instanceof HTMLTextAreaElement && emit("update:modelValue", event.target.value),
					});
			},
		}),
	};
});
vi.mock("../toasts", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("../dialogs", () => ({ dialog: { danger: vi.fn(), confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock("./run-now", () => ({ runNow: vi.fn() }));
vi.mock("../models", async (importOriginal) => ({ ...(await importOriginal<typeof import("../models")>()), loadModels: vi.fn() }));
vi.mock("./api", async (importOriginal) => ({
	...(await importOriginal<typeof import("./api")>()),
	createSchedule: vi.fn(),
	updateSchedule: vi.fn(),
	deleteSchedule: vi.fn(),
	loadScheduleRuns: vi.fn(),
	loadSchedules: vi.fn(),
}));

const ZONE = "Europe/London";

function makeSchedule(over: Partial<ScheduleView> = {}): ScheduleView {
	return {
		id: "s1",
		title: "Morning news",
		prompt: "Find the news.",
		model: AUTO_MODEL_ID,
		web: "off",
		workspaceId: null,
		rule: { freq: "daily", hour: 9, minute: 0 },
		timezone: ZONE,
		notify: "every_run",
		includeReplyEmail: false,
		enabled: true,
		pausedReason: null,
		nextRunAt: "2026-12-07T09:00:00.000Z",
		lastRunAt: null,
		lastRunStatus: null,
		needsReconnect: false,
		stats: { runCount: 0, successCount: 0, failureCount: 0, needsApprovalCount: 0, totalCostUsd: 0, totalCredits: 0 },
		createdAt: "2026-12-01T09:00:00.000Z",
		updatedAt: "2026-12-01T09:00:00.000Z",
		...over,
	};
}
function makeRun(over: Partial<ScheduleRunView> = {}): ScheduleRunView {
	return {
		id: "r1",
		scheduledFor: "2026-12-05T09:00:00.000Z",
		threadId: "t1",
		status: "done",
		error: null,
		startedAt: null,
		finishedAt: null,
		durationMs: null,
		costUsd: null,
		credits: 3,
		reconnect: false,
		...over,
	};
}
function makeWorkspace(id: string, name: string): WorkspaceSummary {
	return { id, slug: id, orgAccess: "none", name, description: "", icon: null, access: "owner", memberCount: 0, teamCount: 0, pinned: false, dashboards: [], createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
}

/** The server as the mocks see it: an update answers the schedule changed, and the list has it. */
function serverKeeps(schedule: ScheduleView) {
	let current = schedule;
	vi.mocked(updateSchedule).mockImplementation((_id: string, changes: Partial<ScheduleInput> & { enabled?: boolean }) => {
		current = { ...current, ...changes };
		schedules.value = [current];
		return Promise.resolve(current);
	});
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
const fieldValue = (wrapper: Wrapper, stub: string, label: string): unknown => JSON.parse(fieldInput(wrapper, stub, label).element.value);
const fieldOptions = (wrapper: Wrapper, stub: string, label: string): unknown => JSON.parse(wrapper.find(`[data-stub="${stub}"][data-label="${label}"]`).attributes("data-options") ?? "null");
async function setField(wrapper: Wrapper, stub: string, label: string, value: unknown) {
	const input = fieldInput(wrapper, stub, label);
	input.element.value = JSON.stringify(value);
	await input.trigger("input");
	await flushPromises();
}
async function click(wrapper: Wrapper, selector: string) {
	await wrapper.find(selector).trigger("click");
	await flushPromises();
}
const title = (wrapper: Wrapper) => wrapper.find<HTMLInputElement>('[data-slot="schedule-title"]');
async function typeTitle(wrapper: Wrapper, text: string) {
	await title(wrapper).setValue(text);
	await flushPromises();
}
async function typePrompt(wrapper: Wrapper, text: string) {
	await wrapper.find('[data-stub="MarkdownEditor"]').setValue(text);
	await flushPromises();
}
const lastDanger = () => {
	const args = vi.mocked(dialog.danger).mock.lastCall?.[0];
	if (!args) throw new Error("No dialog asked.");
	return args;
};
const confirmDanger = async () => {
	await lastDanger().onConfirm?.({ close: () => undefined, setError: () => undefined });
	await flushPromises();
};

type Handler = (...args: unknown[]) => unknown;
const isHandler = (value: unknown): value is Handler => typeof value === "function";
/** A Dropdown option's onClick by its label, or a component's own listener by its name. */
function handlerOf(source: unknown, label: string): Handler {
	const options: unknown[] = Array.isArray(source) ? source : [source];
	for (const option of options) {
		if (typeof option !== "object" || option === null) continue;
		if ("label" in option && option.label === label && "onClick" in option && isHandler(option.onClick)) return option.onClick;
		const own: unknown = Reflect.get(option, label);
		if (isHandler(own)) return own;
	}
	throw new Error(`No handler "${label}".`);
}

/** A stub's attribute, read from its instance: `name` "" gives all of them. */
function attrOf(vm: unknown, name: string): unknown {
	if (typeof vm !== "object" || vm === null) return undefined;
	const attrs: unknown = Reflect.get(vm, "$attrs");
	if (!name || typeof attrs !== "object" || attrs === null) return attrs;
	const value: unknown = Reflect.get(attrs, name);
	return value;
}

let mounted: { unmount: () => void }[] = [];
async function mountPage(id: string) {
	const wrapper = mount(SchedulePage, { props: { id }, attachTo: document.body });
	mounted.push(wrapper);
	await flushPromises();
	return wrapper;
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(loadScheduleRuns).mockResolvedValue({ runs: [], nextOffset: null });
	vi.mocked(runNow).mockResolvedValue(undefined);
	schedules.value = [];
	savedTimezone.value = ZONE;
	models.value = [{ id: AUTO_MODEL_ID, name: "Auto" }];
	defaultModel.value = "";
	workspaces.value = [];
	leaveGuard.value = null;
	Object.assign(settings, { open: true, tab: "schedules", connector: null, schedule: null });
});

afterEach(() => {
	for (const wrapper of mounted) wrapper.unmount();
	mounted = [];
	document.body.innerHTML = "";
});

describe("SchedulePage, a new schedule", () => {
	it("starts on a daily 9:00 schedule with the default model, at its title", async () => {
		defaultModel.value = "anthropic/claude";
		const wrapper = await mountPage("new");
		expect(document.activeElement).toBe(title(wrapper).element);
		expect(fieldValue(wrapper, "Select", "Repeats")).toBe("daily");
		expect(fieldValue(wrapper, "FormControl", "Time")).toBe("09:00");
		expect(fieldValue(wrapper, "Combobox", "Time zone")).toBe(ZONE);
		expect(fieldValue(wrapper, "Select", "Model")).toBe("anthropic/claude");
		expect(fieldOptions(wrapper, "Select", "Model")).toEqual([
			{ label: "Auto", value: AUTO_MODEL_ID },
			{ label: "anthropic/claude", value: "anthropic/claude" },
		]);
		expect(fieldValue(wrapper, "Select", "Workspace")).toBe("none");
		expect(button(wrapper, "Create").attributes("disabled")).toBeUndefined();
		expect(button(wrapper, "Run now").exists()).toBe(false);
		expect(wrapper.find('[data-slot="schedule-performance"]').exists()).toBe(false);
		expect(loadScheduleRuns).not.toHaveBeenCalled();
		expect(loadModels).not.toHaveBeenCalled();
	});

	it("loads the models when there are none, and starts on Auto without a default", async () => {
		models.value = [];
		const wrapper = await mountPage("new");
		expect(loadModels).toHaveBeenCalled();
		expect(fieldValue(wrapper, "Select", "Model")).toBe(AUTO_MODEL_ID);
	});

	it("shows the prompt's stand-in until the editor loads", () => {
		const wrapper = mount(SchedulePage, { props: { id: "new" } });
		mounted.push(wrapper);
		expect(wrapper.find('[aria-busy="true"]').text()).toContain("Find the three most important AI news stories");
	});

	it("says what is missing once the person tries to save", async () => {
		const wrapper = await mountPage("new");
		title(wrapper).element.blur();
		await click(wrapper, '[data-stub="Button"][data-label="Create"]');
		expect(wrapper.text()).toContain("Give it a title.");
		expect(wrapper.text()).toContain("Write the prompt to run.");
		expect(title(wrapper).attributes("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(title(wrapper).element);
		expect(wrapper.find('[data-stub="MarkdownEditor"]').attributes("data-invalid")).toBe("true");

		await typeTitle(wrapper, "News");
		await wrapper.find("form").trigger("submit");
		await flushPromises();
		expect(wrapper.text()).not.toContain("Give it a title.");
		expect(wrapper.text()).toContain("Write the prompt to run.");
		expect(createSchedule).not.toHaveBeenCalled();
	});

	it("asks for a time, a date and a day", async () => {
		const wrapper = await mountPage("new");
		await typeTitle(wrapper, "News");
		await typePrompt(wrapper, "Find it");
		await setField(wrapper, "FormControl", "Time", "");
		await click(wrapper, '[data-stub="Button"][data-label="Create"]');
		expect(wrapper.text()).toContain("Pick a time.");

		await setField(wrapper, "Select", "Repeats", "once");
		await setField(wrapper, "FormControl", "Date", "");
		expect(wrapper.text()).toContain("Pick a date.");

		await setField(wrapper, "Select", "Repeats", "weekly");
		await click(wrapper, '[data-stub="Button"][data-label="Mon"]');
		expect(wrapper.text()).toContain("Pick at least one day.");
		expect(createSchedule).not.toHaveBeenCalled();
	});

	it("creates the schedule and opens its page", async () => {
		const wrapper = await mountPage("new");
		await typeTitle(wrapper, "  News  ");
		await typePrompt(wrapper, " Find it ");
		await setField(wrapper, "Checkbox", "Search the web", true);
		await setField(wrapper, "Checkbox", "Include the answer in the email", true);
		await setField(wrapper, "Combobox", "Time zone", "Asia/Kolkata");
		await setField(wrapper, "Select", "Model", "openai/gpt");
		const saved = makeSchedule({ id: "s9", title: "News" });
		vi.mocked(createSchedule).mockResolvedValueOnce(saved);
		await click(wrapper, '[data-stub="Button"][data-label="Create"]');
		expect(createSchedule).toHaveBeenCalledWith({
			title: "News",
			prompt: "Find it",
			model: "openai/gpt",
			web: "search",
			workspaceId: null,
			rule: { freq: "daily", hour: 9, minute: 0 },
			timezone: "Asia/Kolkata",
			notify: "every_run",
			includeReplyEmail: true,
		});
		expect(toast.success).toHaveBeenCalledWith("Schedule created");
		expect(settings.schedule).toBe("s9");
		expect(leaveGuard.value).toBeNull();
	});

	it("saves each kind of rule", async () => {
		workspaces.value = [makeWorkspace("w1", "HR")];
		const wrapper = await mountPage("new");
		await typeTitle(wrapper, "News");
		await typePrompt(wrapper, "Find it");
		vi.mocked(createSchedule).mockResolvedValue(makeSchedule());
		const savedRule = () => vi.mocked(createSchedule).mock.lastCall?.[0].rule;
		const save = () => click(wrapper, '[data-stub="Button"][data-label="Create"]');

		await setField(wrapper, "Select", "Repeats", "hourly");
		expect(fieldInput(wrapper, "FormControl", "Time").exists()).toBe(false);
		await setField(wrapper, "Select", "Minute", 15);
		await save();
		expect(savedRule()).toEqual({ freq: "hourly", minute: 15 });

		// The page is the schedule's now: a new mount for each rule.
		const fresh = async () => {
			const page = await mountPage("new");
			await typeTitle(page, "News");
			await typePrompt(page, "Find it");
			return page;
		};
		const weekly = await fresh();
		await setField(weekly, "Select", "Repeats", "weekly");
		await setField(weekly, "FormControl", "Time", "18:30");
		await click(weekly, '[data-stub="Button"][data-label="Fri"]');
		await click(weekly, '[data-stub="Button"][data-label="Sun"]');
		expect(button(weekly, "Fri").attributes("aria-pressed")).toBe("true");
		expect(button(weekly, "Tue").attributes("aria-pressed")).toBe("false");
		await click(weekly, '[data-stub="Button"][data-label="Create"]');
		expect(savedRule()).toEqual({ freq: "weekly", byweekday: [0, 1, 5], hour: 18, minute: 30 });

		const monthly = await fresh();
		await setField(monthly, "Select", "Repeats", "monthly");
		await setField(monthly, "Select", "Day of the month", 31);
		await setField(monthly, "Select", "Workspace", "w1");
		await setField(monthly, "Select", "Email me", "off");
		expect(fieldInput(monthly, "Checkbox", "Include the answer in the email").exists()).toBe(false);
		await click(monthly, '[data-stub="Button"][data-label="Create"]');
		expect(vi.mocked(createSchedule).mock.lastCall?.[0]).toMatchObject({
			rule: { freq: "monthly", bymonthday: 31, hour: 9, minute: 0 },
			workspaceId: "w1",
			notify: "off",
			includeReplyEmail: false,
		});

		const once = await fresh();
		await setField(once, "Select", "Repeats", "once");
		await setField(once, "FormControl", "Date", "2026-12-24");
		await setField(once, "FormControl", "Time", "07:15");
		await click(once, '[data-stub="Button"][data-label="Create"]');
		expect(savedRule()).toEqual({ freq: "once", runAt: "2026-12-24T07:15" });
	});

	it("says why it was not saved", async () => {
		const wrapper = await mountPage("new");
		await typeTitle(wrapper, "News");
		await typePrompt(wrapper, "Find it");
		vi.mocked(createSchedule).mockRejectedValueOnce(new Error("Too many schedules"));
		await click(wrapper, '[data-stub="Button"][data-label="Create"]');
		expect(toast.error).toHaveBeenLastCalledWith("Too many schedules");
		vi.mocked(createSchedule).mockRejectedValueOnce("x");
		await click(wrapper, '[data-stub="Button"][data-label="Create"]');
		expect(toast.error).toHaveBeenLastCalledWith("Not saved.");
		expect(button(wrapper, "Create").attributes("data-loading")).toBe("false");
	});

	it("asks before leaving words that are not saved", async () => {
		const wrapper = await mountPage("new");
		settings.schedule = "new";
		await click(wrapper, '[data-stub="Button"][data-label="Schedules"]');
		expect(dialog.danger).not.toHaveBeenCalled();
		expect(settings.schedule).toBeNull();

		settings.schedule = "new";
		await typeTitle(wrapper, "News");
		await click(wrapper, '[data-stub="Button"][data-label="Schedules"]');
		expect(lastDanger()).toMatchObject({ title: "Discard your changes?", message: "This schedule is not saved yet.", confirmLabel: "Discard" });
		expect(settings.schedule).toBe("new");
		await confirmDanger();
		expect(settings.schedule).toBeNull();

		// Settings asks the page before it leaves.
		const go = vi.fn();
		leaving(go);
		expect(go).not.toHaveBeenCalled();
		expect(dialog.danger).toHaveBeenCalledTimes(2);
	});

	it("stops guarding when it goes, unless another page guards", async () => {
		const wrapper = await mountPage("new");
		expect(leaveGuard.value).not.toBeNull();
		wrapper.unmount();
		expect(leaveGuard.value).toBeNull();

		const other = await mountPage("new");
		const theirs = (leave: () => void) => leave();
		leaveGuard.value = theirs;
		other.unmount();
		expect(leaveGuard.value).toBe(theirs);
		mounted = [];
	});
});

describe("SchedulePage, a saved schedule", () => {
	it("shows the skeleton while the list loads, then fills the form when the schedule arrives", async () => {
		schedules.value = undefined;
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[aria-label="Loading the schedule"]').exists()).toBe(true);
		expect(button(wrapper, "More actions").attributes("disabled")).toBeDefined();
		expect(button(wrapper, "Run now").attributes("disabled")).toBeDefined();

		schedules.value = [makeSchedule({ title: "Arrived", rule: { freq: "hourly", minute: 30 } })];
		await flushPromises();
		expect(title(wrapper).element.value).toBe("Arrived");
		expect(fieldValue(wrapper, "Select", "Minute")).toBe(30);
		expect(button(wrapper, "Save").attributes("disabled")).toBeDefined();
	});

	it("says when the schedule is gone, and goes back", async () => {
		settings.schedule = "s1";
		const wrapper = await mountPage("s1");
		expect(wrapper.text()).toContain("This schedule was not found");
		expect(button(wrapper, "Run now").exists()).toBe(false);
		await click(wrapper, '[data-stub="Button"][data-label="Back to Schedules"]');
		expect(settings.schedule).toBeNull();
	});

	it("fills the form from each kind of rule", async () => {
		const rules: ScheduleView["rule"][] = [
			{ freq: "once", runAt: "2026-12-24T07:15" },
			{ freq: "weekly", byweekday: [2, 4], hour: 18, minute: 5 },
			{ freq: "monthly", bymonthday: 15, hour: 8, minute: 0 },
		];
		schedules.value = rules.map((rule, index) => makeSchedule({ id: `s${index}`, rule }));
		const once = await mountPage("s0");
		expect(fieldValue(once, "FormControl", "Date")).toBe("2026-12-24");
		expect(fieldValue(once, "FormControl", "Time")).toBe("07:15");
		const weekly = await mountPage("s1");
		expect(button(weekly, "Tue").attributes("aria-pressed")).toBe("true");
		expect(button(weekly, "Thu").attributes("aria-pressed")).toBe("true");
		expect(fieldValue(weekly, "FormControl", "Time")).toBe("18:05");
		const monthly = await mountPage("s2");
		expect(fieldValue(monthly, "Select", "Day of the month")).toBe(15);
	});

	it("keeps a model that is not in the list, and lists the workspaces", async () => {
		models.value = [{ id: AUTO_MODEL_ID, name: "Auto" }, { id: "openai/gpt", name: "GPT" }];
		workspaces.value = [makeWorkspace("w1", "HR")];
		schedules.value = [makeSchedule({ model: "old/model", workspaceId: "w1" })];
		const wrapper = await mountPage("s1");
		expect(fieldOptions(wrapper, "Select", "Model")).toEqual([
			{ label: "Auto", value: AUTO_MODEL_ID },
			{ label: "GPT", value: "openai/gpt" },
			{ label: "old/model", value: "old/model" },
		]);
		expect(fieldOptions(wrapper, "Select", "Workspace")).toEqual([
			{ label: "None", value: "none" },
			{ label: "HR", value: "w1" },
		]);
		expect(fieldValue(wrapper, "Select", "Workspace")).toBe("w1");
	});

	it("says when it runs next, or why it does not", async () => {
		schedules.value = [
			makeSchedule({ id: "active" }),
			makeSchedule({ id: "waiting", lastRunStatus: "needs_approval" }),
			makeSchedule({ id: "done", enabled: false, rule: { freq: "once", runAt: "2026-12-01T09:00" }, lastRunAt: "2026-12-01T09:00:00Z", nextRunAt: null }),
			makeSchedule({ id: "paused", enabled: false, nextRunAt: null }),
			makeSchedule({ id: "nonext", nextRunAt: null }),
		];
		const status = async (id: string) => (await mountPage(id)).find('[data-slot="schedule-status"]');
		const active = await status("active");
		expect(active.text()).toMatch(/^Next run /);
		expect(active.attributes("title")).toContain("2026");
		expect((await status("waiting")).text()).toBe("A run is waiting for you");
		expect((await status("done")).text()).toBe("Done");
		expect((await status("paused")).text()).toBe("Paused");
		const none = await status("nonext");
		expect(none.exists()).toBe(false);
	});

	it("saves edits, and Run now waits for them", async () => {
		const schedule = makeSchedule();
		schedules.value = [schedule];
		serverKeeps(schedule);
		const wrapper = await mountPage("s1");
		expect(button(wrapper, "Run now").attributes("disabled")).toBeUndefined();
		await typeTitle(wrapper, "Evening news");
		expect(button(wrapper, "Run now").attributes("disabled")).toBeDefined();
		expect(button(wrapper, "Run now").attributes("title")).toBe("Save your changes first");
		await click(wrapper, '[data-stub="Button"][data-label="Save"]');
		expect(updateSchedule).toHaveBeenCalledWith("s1", expect.objectContaining({ title: "Evening news" }));
		expect(toast.success).toHaveBeenCalledWith("Saved");
		expect(button(wrapper, "Save").attributes("disabled")).toBeDefined();
		expect(button(wrapper, "Run now").attributes("disabled")).toBeUndefined();
	});

	it("runs now", async () => {
		const schedule = makeSchedule();
		schedules.value = [schedule];
		const wrapper = await mountPage("s1");
		const done = deferred<undefined>();
		vi.mocked(runNow).mockReturnValueOnce(done.promise);
		await click(wrapper, '[data-stub="Button"][data-label="Run now"]');
		expect(runNow).toHaveBeenCalledWith(schedule);
		expect(button(wrapper, "Run now").attributes("data-loading")).toBe("true");
		done.resolve(undefined);
		await flushPromises();
		expect(button(wrapper, "Run now").attributes("data-loading")).toBe("false");
	});

	it("asks before leaving edits, naming the schedule", async () => {
		schedules.value = [makeSchedule()];
		const wrapper = await mountPage("s1");
		await typeTitle(wrapper, "Changed");
		await click(wrapper, '[data-stub="Button"][data-label="Schedules"]');
		expect(lastDanger().message).toBe("“Morning news” keeps what was last saved.");
	});

	it("pauses and deletes from its menu", async () => {
		const schedule = makeSchedule();
		schedules.value = [schedule];
		serverKeeps(schedule);
		const wrapper = await mountPage("s1");
		expect(wrapper.findAll("[data-option]").map((each) => each.text())).toEqual(["Pause", "Delete"]);
		await click(wrapper, '[data-option="Pause"]');
		expect(updateSchedule).toHaveBeenCalledWith("s1", { enabled: false });
		expect(toast.success).toHaveBeenCalledWith("Paused");
		expect(wrapper.findAll("[data-option]").map((each) => each.text())).toEqual(["Resume", "Delete"]);

		vi.mocked(updateSchedule).mockRejectedValueOnce(new Error("Locked"));
		await click(wrapper, '[data-option="Resume"]');
		expect(toast.error).toHaveBeenLastCalledWith("Locked");
		vi.mocked(updateSchedule).mockRejectedValueOnce(0);
		await click(wrapper, '[data-option="Resume"]');
		expect(toast.error).toHaveBeenLastCalledWith("Not saved.");

		settings.schedule = "s1";
		vi.mocked(deleteSchedule).mockResolvedValueOnce(undefined);
		await click(wrapper, '[data-option="Delete"]');
		expect(lastDanger()).toMatchObject({ title: "Delete “Morning news”?", confirmLabel: "Delete" });
		await confirmDanger();
		expect(deleteSchedule).toHaveBeenCalledWith("s1");
		expect(settings.schedule).toBeNull();
		expect(toast.success).toHaveBeenLastCalledWith("Deleted “Morning news”");
	});

	it("does nothing from a menu or button that outlived its schedule", async () => {
		schedules.value = [makeSchedule()];
		const wrapper = await mountPage("s1");
		const options = attrOf(wrapper.findComponent({ name: "Dropdown" }).vm, "options");
		const runNowButton = wrapper.findAllComponents({ name: "Button" }).find((each) => attrOf(each.vm, "label") === "Run now");
		const runAttrs = attrOf(runNowButton?.vm, "");
		schedules.value = [];
		await flushPromises();
		handlerOf(options, "Pause")();
		handlerOf(options, "Delete")();
		handlerOf(runAttrs, "onClick")();
		await flushPromises();
		expect(updateSchedule).not.toHaveBeenCalled();
		expect(dialog.danger).not.toHaveBeenCalled();
		expect(runNow).not.toHaveBeenCalled();
	});

	it("offers no Resume for a one-time schedule that ran", async () => {
		schedules.value = [makeSchedule({ enabled: false, rule: { freq: "once", runAt: "2026-12-01T09:00" }, lastRunAt: "2026-12-01T09:00:00Z" })];
		const wrapper = await mountPage("s1");
		expect(wrapper.findAll("[data-option]").map((each) => each.text())).toEqual(["Delete"]);
	});

	it("saves the edits before it resumes, and does not resume when they are not saved", async () => {
		const schedule = makeSchedule({ enabled: false });
		schedules.value = [schedule];
		const wrapper = await mountPage("s1");
		await typeTitle(wrapper, "Fixed");
		vi.mocked(updateSchedule).mockRejectedValueOnce(new Error("Bad prompt"));
		await click(wrapper, '[data-option="Resume"]');
		expect(updateSchedule).toHaveBeenCalledTimes(1);
		expect(toast.error).toHaveBeenLastCalledWith("Bad prompt");

		serverKeeps(schedule);
		await click(wrapper, '[data-option="Resume"]');
		expect(updateSchedule).toHaveBeenNthCalledWith(2, "s1", expect.objectContaining({ title: "Fixed" }));
		expect(updateSchedule).toHaveBeenNthCalledWith(3, "s1", { enabled: true });
		expect(toast.success).toHaveBeenLastCalledWith("Resumed");
	});

	it("explains why Ponder paused it, with Resume and the latest run", async () => {
		schedules.value = [makeSchedule({ enabled: false, pausedReason: "It failed 3 times in a row. Check the latest run, then resume it." })];
		serverKeeps(schedules.value[0] ?? makeSchedule());
		vi.mocked(loadScheduleRuns).mockResolvedValue({ runs: [makeRun({ threadId: "t9" })], nextOffset: null });
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[data-slot="schedule-status"]').exists()).toBe(false);
		const alert = wrapper.find('[data-stub="Alert"]');
		expect(alert.text()).toContain("Ponder paused this schedule");
		expect(alert.find('[data-slot="description"]').text()).toBe("It failed 3 times in a row.");
		expect(wrapper.findAll("[data-option]").map((each) => each.text())).toEqual(["Delete"]);

		await click(wrapper, '[data-action="secondary"]');
		expect(wrapper.emitted("openThread")).toEqual([["t9"]]);

		await typeTitle(wrapper, "Changed");
		expect(wrapper.find('[data-action="primary"]').text()).toBe("Save and resume");
		await click(wrapper, '[data-action="primary"]');
		expect(updateSchedule).toHaveBeenLastCalledWith("s1", { enabled: true });
	});

	it("has no latest-run button before any run", async () => {
		schedules.value = [makeSchedule({ enabled: false, pausedReason: "Paused." })];
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[data-action="primary"]').text()).toBe("Resume");
		expect(wrapper.find('[data-action="secondary"]').exists()).toBe(false);
	});

	it("offers Reconnect when a connector needs a new sign-in", async () => {
		schedules.value = [makeSchedule({ enabled: false, needsReconnect: true, pausedReason: "Linear needs you. Reconnect it in Settings, Connectors, then resume it." })];
		serverKeeps(schedules.value[0] ?? makeSchedule());
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[data-slot="description"]').text()).toBe("Linear needs you.");
		await click(wrapper, '[data-action="secondary"]');
		expect(updateSchedule).toHaveBeenCalledWith("s1", { enabled: true });
		await click(wrapper, '[data-action="primary"]');
		expect(settings.tab).toBe("connectors");
	});

	it("offers Reconnect on a schedule that still runs", async () => {
		schedules.value = [makeSchedule({ needsReconnect: true })];
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[data-stub="Alert"]').text()).toContain("A connector needs you to sign in again");
		await click(wrapper, '[data-action="primary"]');
		expect(settings.tab).toBe("connectors");
	});
});

describe("SchedulePage, the runs", () => {
	it("shows the totals and the runs, opens a run's chat and loads more", async () => {
		schedules.value = [makeSchedule({ stats: { runCount: 4, successCount: 3, failureCount: 1, needsApprovalCount: 0, totalCostUsd: 0.1, totalCredits: 36 } })];
		vi.mocked(loadScheduleRuns).mockResolvedValueOnce({ runs: [makeRun()], nextOffset: 20 });
		const wrapper = await mountPage("s1");
		expect(loadScheduleRuns).toHaveBeenCalledWith("s1", 0);
		expect(wrapper.find('[data-slot="schedule-totals"]').text()).toBe("Last 30 days · 3 done · 1 failed · 36 credits");
		expect(wrapper.findAll('[data-slot="schedule-runs"] li')).toHaveLength(1);

		await click(wrapper, '[data-slot="schedule-runs"] button');
		expect(wrapper.emitted("openThread")).toEqual([["t1"]]);

		vi.mocked(loadScheduleRuns).mockResolvedValueOnce({ runs: [makeRun({ id: "r2", threadId: null })], nextOffset: null });
		await click(wrapper, '[data-stub="Button"][data-label="Load more"]');
		expect(loadScheduleRuns).toHaveBeenLastCalledWith("s1", 20);
		expect(wrapper.findAll('[data-slot="schedule-runs"] li')).toHaveLength(2);
		expect(button(wrapper, "Load more").exists()).toBe(false);
	});

	it("leaves out failures that did not happen in the totals", async () => {
		schedules.value = [makeSchedule({ stats: { runCount: 2, successCount: 2, failureCount: 0, needsApprovalCount: 0, totalCostUsd: 0, totalCredits: 4 } })];
		const wrapper = await mountPage("s1");
		expect(wrapper.find('[data-slot="schedule-totals"]').text()).toBe("Last 30 days · 2 done · 4 credits");
	});

	it("says why the runs did not load, and tries again", async () => {
		schedules.value = [makeSchedule()];
		vi.mocked(loadScheduleRuns).mockRejectedValueOnce(new Error("Runs are down"));
		const wrapper = await mountPage("s1");
		expect(wrapper.text()).toContain("Runs are down");
		vi.mocked(loadScheduleRuns).mockRejectedValueOnce("x");
		await click(wrapper, '[data-stub="Button"][data-label="Try again"]');
		expect(wrapper.text()).toContain("The runs could not load.");
		vi.mocked(loadScheduleRuns).mockResolvedValueOnce({ runs: [], nextOffset: null });
		await click(wrapper, '[data-stub="Button"][data-label="Try again"]');
		expect(wrapper.text()).toContain("No runs yet.");
	});

	it("loads the runs again when a run starts or settles", async () => {
		schedules.value = [makeSchedule()];
		await mountPage("s1");
		expect(loadScheduleRuns).toHaveBeenCalledTimes(1);
		schedules.value = [makeSchedule({ lastRunAt: "2026-12-06T09:00:00Z", lastRunStatus: "started" })];
		await nextTick();
		await flushPromises();
		expect(loadScheduleRuns).toHaveBeenCalledTimes(2);
		schedules.value = [makeSchedule({ lastRunAt: "2026-12-06T09:00:00Z", lastRunStatus: "started", title: "Same run" })];
		await flushPromises();
		expect(loadScheduleRuns).toHaveBeenCalledTimes(2);
	});
});
