// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { ToolMessagePart } from "frappe-ui-ai-elements";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Slots, type VNode } from "vue";
import { AUTO_MODEL_ID } from "../../shared/auto-model";
import type { SchedulePreview } from "../../shared/schedules";
import { models } from "../models";
import { settings } from "../settings/state";
import { workspaces, type WorkspaceSummary } from "../workspaces/store";
import { loadSchedules, savedTimezone, schedules, schedulesError, type ScheduleView } from "./api";
import { webToolRegistry } from "../tools/builtins";
import { drawWith } from "../tools/drawings";
import * as renderers from "../tools/renderers";
import { previewOf } from "./approval";
import ScheduleRow from "./ScheduleRow.vue";
import ScheduleRowsSkeleton from "./ScheduleRowsSkeleton.vue";
import SchedulesPanel from "./SchedulesPanel.vue";

/**
 * Settings → Schedules' list, and the chat's create_schedule card. frappe-ui's and
 * frappe-ui-ai-elements' components are plain elements that show their props: a Button or
 * a ConfirmationAction is a <button>. The schedule preview is a mock.
 */
vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	type Fn = (...args: unknown[]) => unknown;
	const isFn = (value: unknown): value is Fn => typeof value === "function";
	const call = (fn: unknown, ...args: unknown[]) => (isFn(fn) ? fn(...args) : undefined);
	const allSlots = (slots: Slots): VNode[] => Object.values(slots).flatMap((slot) => (slot ? slot() : []));
	const plain = (name: string) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { slots }) {
				return () => h("div", { "data-stub": name }, allSlots(slots));
			},
		});
	return {
		Skeleton: plain("Skeleton"),
		ScrollArea: plain("ScrollArea"),
		Button: defineComponent({
			name: "Button",
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () =>
					h(
						"button",
						{ type: "button", "data-stub": "Button", "data-label": String(attrs.label ?? ""), onClick: (event: Event) => call(attrs.onClick, event) },
						String(attrs.label ?? ""),
					);
			},
		}),
	};
});

vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h } = await import("vue");
	type Fn = (...args: unknown[]) => unknown;
	const isFn = (value: unknown): value is Fn => typeof value === "function";
	const call = (fn: unknown, ...args: unknown[]) => (isFn(fn) ? fn(...args) : undefined);
	const allSlots = (slots: Slots): VNode[] => Object.values(slots).flatMap((slot) => (slot ? slot() : []));
	/** A component as a <div> with the props it got as data attributes, and its slots inside. */
	const shows = (name: string, ...props: string[]) =>
		defineComponent({
			name,
			inheritAttrs: false,
			setup(_, { attrs, slots }) {
				return () =>
					h(
						"div",
						{
							"data-stub": name,
							...Object.fromEntries(props.map((prop) => [`data-${prop}`, typeof attrs[prop] === "string" ? attrs[prop] : JSON.stringify(attrs[prop] ?? null)])),
						},
						allSlots(slots),
					);
			},
		});
	return {
		Confirmation: shows("Confirmation", "state", "icon"),
		ConfirmationActions: shows("ConfirmationActions"),
		ConfirmationTitle: shows("ConfirmationTitle", "title"),
		MessageResponse: shows("MessageResponse", "content"),
		Tool: shows("Tool"),
		ToolContent: shows("ToolContent"),
		ToolHeader: shows("ToolHeader", "title", "state", "tool-name"),
		ToolOutput: shows("ToolOutput", "error-text"),
		ConfirmationAction: defineComponent({
			name: "ConfirmationAction",
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () =>
					h(
						"button",
						{ type: "button", "data-stub": "ConfirmationAction", "data-label": String(attrs.label ?? ""), disabled: attrs.disabled === true, onClick: () => call(attrs.onClick) },
						String(attrs.label ?? ""),
					);
			},
		}),
		getToolName: (part: ToolMessagePart) => (part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length)),
	};
});

vi.mock("./approval", async (importOriginal) => ({ ...(await importOriginal<typeof import("./approval")>()), previewOf: vi.fn() }));
vi.mock("./api", async (importOriginal) => ({ ...(await importOriginal<typeof import("./api")>()), loadSchedules: vi.fn() }));

const CreateSchedule = webToolRegistry.get("create_schedule")!.renderer!;
drawWith(renderers);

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
function makeWorkspace(id: string, name: string): WorkspaceSummary {
	return {
		id,
		slug: id,
		orgAccess: "none",
		name,
		description: "",
		icon: null,
		access: "owner",
		memberCount: 0,
		teamCount: 0,
		pinned: false,
		dashboards: [],
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
	};
}
const preview = (over: Partial<SchedulePreview> = {}): SchedulePreview => ({ timezone: ZONE, timezoneSource: "saved", nextRunAt: "2026-12-07T09:00:00.000Z", ...over });

const asked = (input: Record<string, unknown>): ToolMessagePart => ({
	type: "tool-create_schedule",
	toolCallId: "call-1",
	state: "approval-requested",
	input,
	approval: { id: "ap-1" },
});

type Wrapper = VueWrapper | ReturnType<VueWrapper["find"]>;
async function click(wrapper: Wrapper, selector: string) {
	await wrapper.find(selector).trigger("click");
	await flushPromises();
}

// A card left mounted would ask for its preview again when the next test sets the zone.
enableAutoUnmount(afterEach);

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(previewOf).mockReturnValue(preview());
	savedTimezone.value = ZONE;
	schedules.value = undefined;
	schedulesError.value = "";
	models.value = [
		{ id: AUTO_MODEL_ID, name: "Auto" },
		{ id: "openai/gpt", name: "GPT" },
	];
	workspaces.value = [makeWorkspace("w1", "HR")];
	Object.assign(settings, { open: false, tab: "account", connector: null, schedule: null });
});

describe("create_schedule, while it waits for the person", () => {
	const daily = { freq: "daily", hour: 9, minute: 0 };

	it("asks about the schedule, says when it runs and what it does, and answers", async () => {
		const onApprove = vi.fn<() => void>();
		const onDeny = vi.fn<() => void>();
		const wrapper = mount(CreateSchedule, {
			props: {
				onApprove,
				onDeny,
				part: asked({
					title: " Tea facts ",
					prompt: "Tell me a tea fact.",
					rule: daily,
					timezone: ZONE,
					web: "search",
					workspaceId: "w1",
					model: "openai/gpt",
					notify: "failures_only",
				}),
			},
		});
		expect(previewOf).toHaveBeenCalledWith(daily, ZONE);
		expect(wrapper.find('[data-stub="Confirmation"]').attributes("data-icon")).toBe("lucide-calendar-clock");
		expect(wrapper.find('[data-stub="ConfirmationTitle"]').attributes("data-title")).toBe("Create the schedule “Tea facts”?");
		expect(wrapper.find('[data-slot="schedule-when"]').text()).toBe("Every day at 9:00 AM");
		expect(wrapper.find('[data-slot="schedule-when"]').classes()).toContain("text-ink-gray-6");
		expect(wrapper.find('[data-slot="schedule-options"]').text()).toBe("· Searches the web · Runs in “HR” · GPT · Emails when a run needs you");

		expect(wrapper.find('[data-slot="schedule-prompt"]').exists()).toBe(false);
		await click(wrapper, "button[aria-expanded]");
		expect(wrapper.find("button[aria-expanded]").text()).toBe("Hide prompt");
		expect(wrapper.find('[data-stub="MessageResponse"]').attributes("data-content")).toBe("Tell me a tea fact.");
		await click(wrapper, "button[aria-expanded]");
		expect(wrapper.find('[data-slot="schedule-prompt"]').exists()).toBe(false);

		await click(wrapper, '[data-stub="ConfirmationAction"][data-label="Deny"]');
		expect(onDeny).toHaveBeenCalledOnce();
		expect(onApprove).not.toHaveBeenCalled();
		await click(wrapper, '[data-stub="ConfirmationAction"][data-label="Approve"]');
		expect(onApprove).toHaveBeenCalledOnce();
	});

	it("names the zone when it is not the person's own", () => {
		vi.mocked(previewOf).mockReturnValue(preview({ timezone: "Asia/Kolkata", timezoneSource: "given" }));
		const wrapper = mount(CreateSchedule, { props: { part: asked({ rule: daily, timezone: "Asia/Kolkata" }) } });
		expect(wrapper.find('[data-slot="schedule-when"]').text()).toBe("Every day at 9:00 AM · Asia/Kolkata");

		// While the preview loads, the zone the model gave.
		vi.mocked(previewOf).mockReturnValue(undefined);
		const loading = mount(CreateSchedule, { props: { part: asked({ rule: daily, timezone: "America/New_York" }) } });
		expect(loading.find('[data-slot="schedule-when"]').text()).toBe("Every day at 9:00 AM · America/New York");
	});

	it("uses the browser's zone before one is saved", () => {
		savedTimezone.value = null;
		vi.mocked(previewOf).mockReturnValue(null);
		const wrapper = mount(CreateSchedule, { props: { part: asked({ rule: daily }) } });
		expect(previewOf).toHaveBeenCalledWith(daily, undefined);
		expect(wrapper.find('[data-slot="schedule-when"]').text()).toBe("Every day at 9:00 AM");
	});

	it("will not approve a time that has passed", () => {
		vi.mocked(previewOf).mockReturnValue(preview({ nextRunAt: null }));
		const wrapper = mount(CreateSchedule, { props: { part: asked({ title: "Late", rule: { freq: "once", runAt: "2026-01-01T09:00" }, web: "search" }) } });
		const when = wrapper.find('[data-slot="schedule-when"]');
		expect(when.text()).toBe("That time has passed. Ask for a later one.");
		expect(when.classes()).toContain("text-ink-amber-6");
		expect(wrapper.find('[data-slot="schedule-options"]').exists()).toBe(false);
		expect(wrapper.find('[data-stub="ConfirmationAction"][data-label="Approve"]').attributes("disabled")).toBeDefined();
	});

	it("asks plainly when the schedule has no title, prompt or rule, and says nothing about the defaults", () => {
		const wrapper = mount(CreateSchedule, { props: { part: asked({ title: "  ", model: "auto", notify: "off", workspaceId: "gone" }) } });
		expect(wrapper.find('[data-stub="ConfirmationTitle"]').attributes("data-title")).toBe("Create this schedule?");
		expect(previewOf).not.toHaveBeenCalled();
		expect(wrapper.find('[data-slot="schedule-when"]').text()).toBe("");
		expect(wrapper.find('[data-slot="schedule-options"]').text()).toBe("· No emails");
		expect(wrapper.find("button[aria-expanded]").exists()).toBe(false);

		const auto = mount(CreateSchedule, { props: { part: asked({ rule: daily, model: AUTO_MODEL_ID }) } });
		expect(auto.find('[data-slot="schedule-options"]').exists()).toBe(false);
	});

	it("shows when the email will carry the answer, and hides it when finished runs are not emailed", () => {
		const included = mount(CreateSchedule, { props: { part: asked({ rule: daily, includeReplyEmail: true }) } });
		expect(included.find('[data-slot="schedule-options"]').text()).toBe("· Includes the answer in the email");

		const explicit = mount(CreateSchedule, { props: { part: asked({ rule: daily, notify: "every_run", includeReplyEmail: true }) } });
		expect(explicit.find('[data-slot="schedule-options"]').text()).toBe("· Includes the answer in the email");

		const failuresOnly = mount(CreateSchedule, { props: { part: asked({ rule: daily, notify: "failures_only", includeReplyEmail: true }) } });
		expect(failuresOnly.find('[data-slot="schedule-options"]').text()).toBe("· Emails when a run needs you");

		const off = mount(CreateSchedule, { props: { part: asked({ rule: daily, notify: "off", includeReplyEmail: true }) } });
		expect(off.find('[data-slot="schedule-options"]').text()).toBe("· No emails");
	});
});

describe("create_schedule, after the person answered", () => {
	it("opens the schedule it created", async () => {
		const part: ToolMessagePart = {
			type: "tool-create_schedule",
			toolCallId: "call-1",
			state: "output-available",
			input: { title: "Tea facts", rule: { freq: "hourly", minute: 0 } },
			output: { id: "s5" },
		};
		const wrapper = mount(CreateSchedule, { props: { part, streaming: false } });
		expect(wrapper.find('[data-stub="Confirmation"]').exists()).toBe(false);
		const header = wrapper.find('[data-stub="ToolHeader"]');
		expect(header.attributes("data-title")).toBe("Created the schedule “Tea facts”");
		expect(header.attributes("data-tool-name")).toBe("create_schedule");
		expect(wrapper.find("p").text()).toBe("Every hour, on the hour");
		await click(wrapper, '[data-stub="Button"][data-label="Open schedule"]');
		expect(settings).toMatchObject({ open: true, tab: "schedules", schedule: "s5" });
		expect(wrapper.find('[data-stub="ToolOutput"]').exists()).toBe(false);
	});

	it("has nothing to open without a schedule id, and shows an error", () => {
		const noId: ToolMessagePart = { type: "tool-create_schedule", toolCallId: "c", state: "output-available", input: {}, output: "done" };
		const wrapper = mount(CreateSchedule, { props: { part: noId } });
		expect(wrapper.find('[data-stub="Button"]').exists()).toBe(false);
		expect(wrapper.find("p").exists()).toBe(false);

		const failed: ToolMessagePart = { type: "tool-create_schedule", toolCallId: "c", state: "output-error", input: {}, errorText: "Too many schedules" };
		const error = mount(CreateSchedule, { props: { part: failed } });
		expect(error.find('[data-stub="ToolOutput"]').attributes("data-error-text")).toBe("Too many schedules");
		expect(error.find('[data-stub="ToolHeader"]').attributes("data-title")).toBe("Could not create a schedule");

		const streaming: ToolMessagePart = { type: "tool-create_schedule", toolCallId: "c", state: "input-streaming", input: undefined };
		const early = mount(CreateSchedule, { props: { part: streaming, streaming: true } });
		expect(early.find('[data-stub="ToolHeader"]').attributes("data-title")).toBe("Creating a schedule");
	});
});

describe("SchedulesPanel", () => {
	it("says why the list did not load, and tries again", async () => {
		schedulesError.value = "Server error";
		vi.mocked(loadSchedules).mockRejectedValueOnce(new Error("again"));
		const wrapper = mount(SchedulesPanel);
		expect(wrapper.text()).toContain("Your schedules could not load");
		expect(wrapper.text()).toContain("Server error");
		expect(wrapper.find('[data-label="New schedule"]').exists()).toBe(false);
		await click(wrapper, '[data-stub="Button"][data-label="Try again"]');
		expect(loadSchedules).toHaveBeenCalledTimes(1);
	});

	it("shows the rows' shape while the list loads", () => {
		const wrapper = mount(SchedulesPanel);
		expect(wrapper.findComponent(ScheduleRowsSkeleton).exists()).toBe(true);
		expect(wrapper.find('[aria-label="Loading your schedules"]').findAll('[data-stub="Skeleton"]')).toHaveLength(6);
	});

	it("lists the schedules in their order, opens one and makes a new one", async () => {
		schedules.value = [makeSchedule({ id: "paused", title: "Paused one", enabled: false }), makeSchedule({ id: "active", title: "Active one" })];
		const wrapper = mount(SchedulesPanel);
		expect(wrapper.findAll("[data-schedule]").map((row) => row.attributes("data-schedule"))).toEqual(["Active one", "Paused one"]);
		await click(wrapper, '[data-schedule="Paused one"]');
		expect(settings.schedule).toBe("paused");
		await click(wrapper, '[data-stub="Button"][data-label="New schedule"]');
		expect(settings.schedule).toBe("new");
	});

	it("shows the empty state with its own New schedule", async () => {
		schedules.value = [];
		const wrapper = mount(SchedulesPanel);
		expect(wrapper.find('[data-slot="schedules-empty"]').exists()).toBe(true);
		await click(wrapper, '[data-slot="schedules-empty"] [data-stub="Button"][data-label="New schedule"]');
		expect(settings.schedule).toBe("new");
	});
});

describe("ScheduleRow", () => {
	it("says when the schedule runs, and why it does not", () => {
		const active = mount(ScheduleRow, { props: { schedule: makeSchedule() } });
		expect(active.find('[data-slot="schedule-line"]').text()).toBe("Every day at 9:00 AM");

		const paused = mount(ScheduleRow, { props: { schedule: makeSchedule({ enabled: false, pausedReason: "Failed.", timezone: "Asia/Kolkata" }) } });
		const line = paused.find('[data-slot="schedule-line"]');
		expect(line.text()).toBe("Paused by Ponder · Every day at 9:00 AM · Asia/Kolkata");
		expect(line.find("span").classes()).toContain("text-ink-amber-6");
	});

	it("uses the browser's zone before one is saved", () => {
		savedTimezone.value = null;
		const wrapper = mount(ScheduleRow, { props: { schedule: makeSchedule({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) } });
		expect(wrapper.find('[data-slot="schedule-line"]').text()).toBe("Every day at 9:00 AM");
	});
});
