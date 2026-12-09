import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScheduleView } from "./api";
import { cadenceLine, fullTime, inListOrder, nextRunText, RUN_STATUS, statusLine, tomorrow } from "./state";

function makeSchedule(id: string, overrides: Partial<ScheduleView> = {}): ScheduleView {
	return {
		id,
		title: `Schedule ${id}`,
		prompt: "Prompt",
		model: "openai/gpt-4o",
		web: "off",
		workspaceId: null,
		rule: { freq: "daily", hour: 19, minute: 0 },
		timezone: "UTC",
		notify: "off",
		includeReplyEmail: false,
		enabled: true,
		pausedReason: null,
		nextRunAt: "2026-12-08T19:00:00Z",
		lastRunAt: null,
		lastRunStatus: null,
		needsReconnect: false,
		stats: { runCount: 0, successCount: 0, failureCount: 0, needsApprovalCount: 0, totalCostUsd: 0, totalCredits: 0 },
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		...overrides,
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe("web/schedules/state", () => {
	it("defines labels for every run status", () => {
		expect(RUN_STATUS.claimed.label).toBe("Starting");
		expect(RUN_STATUS.started.label).toBe("Running");
		expect(RUN_STATUS.done.label).toBe("");
		expect(RUN_STATUS.failed.label).toBe("Failed");
		expect(RUN_STATUS.needs_approval.label).toBe("Waiting for you");
		expect(RUN_STATUS.skipped_credits.label).toBe("Skipped");
		expect(RUN_STATUS.skipped_busy.label).toBe("Skipped");
		expect(RUN_STATUS.missed.label).toBe("Missed");
	});

	it("formats cadenceLine with timezone only when different from ownZone", () => {
		const daily = makeSchedule("1", { timezone: "Europe/London" });
		expect(cadenceLine(daily, "Europe/London")).not.toContain("London");
		expect(cadenceLine(daily, "UTC")).toContain("·");
		expect(cadenceLine(daily, "UTC")).toContain("Europe/London");
	});

	it("builds statusLine for needs-approval, active, done, paused by Ponder, and user-paused states", () => {
		const waiting = makeSchedule("1", { lastRunStatus: "needs_approval" });
		expect(statusLine(waiting, "UTC")).toMatchObject({ state: "Waiting for you", tone: "text-ink-amber-6" });

		const active = makeSchedule("2", { enabled: true });
		expect(statusLine(active, "UTC")).toMatchObject({ state: "", tone: "" });

		const doneWithRun = makeSchedule("3", {
			enabled: false,
			rule: { freq: "once", runAt: "2026-12-01T10:00" },
			lastRunAt: "2026-12-01T10:00:00Z",
		});
		expect(statusLine(doneWithRun, "UTC").rest).toMatch(/^Ran /);

		const pausedByPonder = makeSchedule("4", { enabled: false, pausedReason: "Connector expired" });
		expect(statusLine(pausedByPonder, "UTC")).toMatchObject({ state: "Paused by Ponder", tone: "text-ink-amber-6" });

		const pausedByUser = makeSchedule("5", { enabled: false, pausedReason: null });
		expect(statusLine(pausedByUser, "UTC")).toMatchObject({ state: "Paused", tone: "text-ink-gray-6" });
	});

	it("sorts schedules by state rank, nextRunAt, then title without mutating input", () => {
		const done = makeSchedule("done", {
			title: "A Done",
			enabled: false,
			rule: { freq: "once", runAt: "2026-12-01T10:00" },
			lastRunAt: "2026-12-01T10:00:00Z",
			nextRunAt: null,
		});
		const pausedB = makeSchedule("pausedB", { title: "Beta", enabled: false, nextRunAt: null });
		const pausedA = makeSchedule("pausedA", { title: "Alpha", enabled: false, nextRunAt: null });
		const activeLater = makeSchedule("later", { title: "Later", nextRunAt: "2026-12-10T09:00:00Z" });
		const activeSoon = makeSchedule("soon", { title: "Soon", nextRunAt: "2026-12-07T09:00:00Z" });
		const approval = makeSchedule("approval", {
			title: "Approval",
			lastRunStatus: "needs_approval",
			nextRunAt: "2026-12-07T09:00:00Z",
		});

		const input = [done, pausedB, activeLater, pausedA, activeSoon, approval];
		const ordered = inListOrder(input);
		expect(ordered.map((s) => s.id)).toEqual(["approval", "soon", "later", "pausedA", "pausedB", "done"]);
		expect(input.map((s) => s.id)).toEqual(["done", "pausedB", "later", "pausedA", "soon", "approval"]);
	});

	it("formats nextRunText, fullTime, and tomorrow", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 6, 12, 0, 0));

		expect(nextRunText({ nextRunAt: null })).toBe("");
		expect(nextRunText({ nextRunAt: new Date(2026, 11, 6, 15, 0, 0).toISOString() })).toMatch(/^Next run /);
		expect(fullTime("2026-12-07T19:00:00Z")).toContain("2026");
		expect(fullTime("2026-12-07T19:00:00Z")).toContain(", ");
		expect(tomorrow()).toBe("2026-12-07");
	});
});
