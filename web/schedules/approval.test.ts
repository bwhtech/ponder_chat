// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { CREATE_SCHEDULE, LIST_SCHEDULES, type SchedulePreview, type ScheduleRule } from "../../shared/schedules";

const previewPostMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("../api", () => ({
	client: {
		api: {
			schedules: {
				preview: { $post: (...args: unknown[]) => previewPostMock(...args) },
			},
		},
	},
	unwrap: <T>(promise: Promise<T>) => promise,
}));

import {
	createTitle,
	previewOf,
	provideAnswerApproval,
	ruleOf,
	SCHEDULE_ICON,
	scheduleLabel,
	textOf,
	useAnswerApproval,
	withScheduleCards,
} from "./approval";

beforeEach(() => {
	previewPostMock.mockReset();
});

describe("web/schedules/approval", () => {
	it("fetches and caches schedule previews and handles failures", async () => {
		const rule: ScheduleRule = { freq: "daily", hour: 9, minute: 0 };
		const preview: SchedulePreview = {
			timezone: "UTC",
			timezoneSource: "given",
			nextRunAt: "2026-12-08T09:00:00Z",
		};
		previewPostMock.mockResolvedValueOnce({ preview });

		expect(previewOf(rule, "UTC")).toBeUndefined();
		// Second call with same key reuses cached in-flight entry
		expect(previewOf(rule, "UTC")).toBeUndefined();
		expect(previewPostMock).toHaveBeenCalledTimes(1);
		expect(previewPostMock).toHaveBeenCalledWith({ json: { rule, timezone: "UTC", browserTimezone: "UTC" } });

		await Promise.resolve();
		expect(previewOf(rule, "UTC")).toEqual(preview);

		// Failing preview caches null and omits undefined timezone
		const failRule: ScheduleRule = { freq: "hourly", minute: 15 };
		previewPostMock.mockRejectedValueOnce(new Error("bad rule"));
		expect(previewOf(failRule, undefined)).toBeUndefined();
		expect(previewPostMock).toHaveBeenLastCalledWith({ json: { rule: failRule, browserTimezone: "UTC" } });
		await Promise.resolve();
		await Promise.resolve();
		expect(previewOf(failRule, undefined)).toBeNull();
	});

	it("validates ruleOf and textOf helpers", () => {
		expect(ruleOf(null)).toBeUndefined();
		expect(ruleOf("daily")).toBeUndefined();
		expect(ruleOf({})).toBeUndefined();
		expect(ruleOf({ freq: "yearly" })).toBeUndefined();
		for (const freq of ["once", "hourly", "daily", "weekly", "monthly"] as const) {
			const candidate = { freq };
			expect(ruleOf(candidate)).toBe(candidate);
		}

		expect(textOf("  Tea facts  ")).toBe("Tea facts");
		expect(textOf("   ")).toBeUndefined();
		expect(textOf(123)).toBeUndefined();
	});

	it("formats createTitle and scheduleLabel for all tool states", () => {
		expect(
			createTitle({ type: `tool-${CREATE_SCHEDULE}`, toolCallId: "tc1", state: "input-streaming", input: {} }),
		).toBe("Creating a schedule");
		expect(
			createTitle({
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc2",
				state: "output-available",
				input: { title: "Tea facts" },
				output: {},
			}),
		).toBe("Created the schedule “Tea facts”");
		expect(
			createTitle({
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc3",
				state: "output-denied",
				input: { title: "Tea facts" },
				approval: { id: "a0", approved: false },
			}),
		).toBe("Did not create the schedule “Tea facts”");
		expect(
			createTitle({
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc4",
				state: "approval-responded",
				input: { title: "Tea facts" },
				approval: { id: "a1", approved: false },
			}),
		).toBe("Did not create the schedule “Tea facts”");
		expect(
			createTitle({
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc5",
				state: "approval-responded",
				input: { title: "Tea facts" },
				approval: { id: "a1", approved: true },
			}),
		).toBe("Creating the schedule “Tea facts”");
		expect(
			createTitle({
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc6",
				state: "output-error",
				input: {},
				errorText: "Failed",
			}),
		).toBe("Could not create a schedule");

		expect(
			scheduleLabel(LIST_SCHEDULES, { type: `tool-${LIST_SCHEDULES}`, toolCallId: "tc7", state: "input-streaming", input: {} }),
		).toEqual({
			title: "Checking your schedules",
			action: "read",
			icon: SCHEDULE_ICON,
		});
		expect(
			scheduleLabel(LIST_SCHEDULES, { type: `tool-${LIST_SCHEDULES}`, toolCallId: "tc8", state: "input-available", input: {} }),
		).toEqual({
			title: "Checking your schedules",
			action: "read",
			icon: SCHEDULE_ICON,
		});
		expect(
			scheduleLabel(LIST_SCHEDULES, {
				type: `tool-${LIST_SCHEDULES}`,
				toolCallId: "tc9",
				state: "output-available",
				input: {},
				output: {},
			}),
		).toEqual({
			title: "Checked your schedules",
			action: "read",
			icon: SCHEDULE_ICON,
		});
		expect(
			scheduleLabel(CREATE_SCHEDULE, {
				type: `tool-${CREATE_SCHEDULE}`,
				toolCallId: "tc10",
				state: "output-available",
				input: { title: "Brief" },
				output: {},
			}),
		).toEqual({
			title: "Created the schedule “Brief”",
			action: "write",
			icon: SCHEDULE_ICON,
		});
		expect(scheduleLabel("other_tool", undefined)).toBeUndefined();
	});

	it("marks pending create_schedule approval parts as automatic without mutating the original message", () => {
		const plain = {
			id: "m1",
			role: "assistant",
			parts: [{ type: "text", text: "Hello" }],
		} as unknown as UIMessage;
		expect(withScheduleCards(plain)).toBe(plain);

		const withApproval = {
			id: "m2",
			role: "assistant",
			parts: [
				{ type: "text", text: "Confirm?" },
				{
					type: `tool-${CREATE_SCHEDULE}`,
					toolCallId: "tc1",
					state: "approval-requested",
					input: { title: "Digest" },
					approval: { id: "ap-1" },
				},
			],
		} as unknown as UIMessage;

		const transformed = withScheduleCards(withApproval);
		expect(transformed).not.toBe(withApproval);
		const part = transformed.parts[1] as unknown as { approval: { id: string; isAutomatic?: boolean } };
		expect(part.approval).toEqual({ id: "ap-1", isAutomatic: true });
		const origPart = withApproval.parts[1] as unknown as { approval: { id: string; isAutomatic?: boolean } };
		expect(origPart.approval.isAutomatic).toBeUndefined();
	});

	it("provides and injects answerApproval with a no-op default", () => {
		const Child = defineComponent({
			setup() {
				const answer = useAnswerApproval();
				return () => h("button", { onClick: () => answer("ap-1", true) }, "Approve");
			},
		});

		const standalone = mount(Child);
		expect(() => standalone.find("button").trigger("click")).not.toThrow();

		const spy = vi.fn();
		const Parent = defineComponent({
			setup() {
				provideAnswerApproval(spy);
				return () => h(Child);
			},
		});
		const nested = mount(Parent);
		void nested.find("button").trigger("click");
		expect(spy).toHaveBeenCalledWith("ap-1", true);
	});
});
