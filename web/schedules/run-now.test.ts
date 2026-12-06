import { beforeEach, describe, expect, it, vi } from "vitest";
import { settings } from "../settings/state";
import type { ScheduleView } from "./api";

const openThreadMock = vi.fn<(...args: unknown[]) => unknown>();
const refreshThreadsMock = vi.fn<(...args: unknown[]) => unknown>();
const runScheduleMock = vi.fn<(...args: unknown[]) => unknown>();
const loadSchedulesMock = vi.fn<(...args: unknown[]) => unknown>();
const toastSuccessMock = vi.fn<(...args: unknown[]) => void>();
const toastErrorMock = vi.fn<(...args: unknown[]) => void>();

vi.mock("../threads", () => ({
	useThreads: () => ({ open: openThreadMock, refresh: refreshThreadsMock }),
}));

vi.mock("../toasts", () => ({
	toast: {
		success: (...args: unknown[]) => toastSuccessMock(...args),
		error: (...args: unknown[]) => toastErrorMock(...args),
	},
}));

vi.mock("./api", () => ({
	runSchedule: (...args: unknown[]) => runScheduleMock(...args),
	loadSchedules: (...args: unknown[]) => loadSchedulesMock(...args),
}));

import { runNow } from "./run-now";

function makeSchedule(): ScheduleView {
	return {
		id: "sched-1",
		title: "Morning Brief",
		prompt: "Summarize",
		model: "openai/gpt-4o",
		web: "off",
		workspaceId: null,
		rule: { freq: "daily", hour: 9, minute: 0 },
		timezone: "UTC",
		notify: "off",
		includeReplyEmail: false,
		enabled: true,
		pausedReason: null,
		nextRunAt: null,
		lastRunAt: null,
		lastRunStatus: null,
		needsReconnect: false,
		stats: { runCount: 0, successCount: 0, failureCount: 0, needsApprovalCount: 0, totalCostUsd: 0, totalCredits: 0 },
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
	};
}

beforeEach(() => {
	settings.open = true;
	openThreadMock.mockReset();
	refreshThreadsMock.mockReset();
	runScheduleMock.mockReset();
	loadSchedulesMock.mockReset();
	toastSuccessMock.mockReset();
	toastErrorMock.mockReset();
	loadSchedulesMock.mockResolvedValue(undefined);
});

describe("web/schedules/run-now", () => {
	it("starts a run, shows success toast with Open chat action, and refreshes threads and schedules", async () => {
		runScheduleMock.mockResolvedValueOnce("thread-42");
		loadSchedulesMock.mockRejectedValueOnce(new Error("ignore reload fail"));

		await runNow(makeSchedule());

		expect(runScheduleMock).toHaveBeenCalledWith("sched-1");
		expect(refreshThreadsMock).toHaveBeenCalledTimes(1);
		expect(loadSchedulesMock).toHaveBeenCalledTimes(1);
		expect(toastSuccessMock).toHaveBeenCalledTimes(1);

		const [message, options] = toastSuccessMock.mock.calls[0] as [
			string,
			{ description: string; action: { label: string; onClick: () => void } },
		];
		expect(message).toBe("Running “Morning Brief”");
		expect(options.description).toBe("The answer opens in a new chat.");
		expect(options.action.label).toBe("Open chat");

		options.action.onClick();
		expect(settings.open).toBe(false);
		expect(openThreadMock).toHaveBeenCalledWith("thread-42");
	});

	it("shows an error toast for Error and non-Error rejections and still refreshes", async () => {
		runScheduleMock.mockRejectedValueOnce(new Error("Out of credits"));
		await runNow(makeSchedule());
		expect(toastErrorMock).toHaveBeenCalledWith("Out of credits");
		expect(refreshThreadsMock).toHaveBeenCalledTimes(1);
		expect(loadSchedulesMock).toHaveBeenCalledTimes(1);

		runScheduleMock.mockRejectedValueOnce("unknown");
		await runNow(makeSchedule());
		expect(toastErrorMock).toHaveBeenCalledWith("The schedule could not run.");
	});
});
