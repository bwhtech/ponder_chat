import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleInput, ScheduleRunView, ScheduleView } from "./api";

const fn = () => vi.fn<(...args: unknown[]) => unknown>();
const mocks = {
	get: fn(),
	post: fn(),
	oneGet: fn(),
	onePatch: fn(),
	oneDelete: fn(),
	oneRunPost: fn(),
};

vi.mock("../api", () => ({
	client: {
		api: {
			schedules: {
				$get: (...args: unknown[]) => mocks.get(...args),
				$post: (...args: unknown[]) => mocks.post(...args),
				":id": {
					$get: (...args: unknown[]) => mocks.oneGet(...args),
					$patch: (...args: unknown[]) => mocks.onePatch(...args),
					$delete: (...args: unknown[]) => mocks.oneDelete(...args),
					run: { $post: (...args: unknown[]) => mocks.oneRunPost(...args) },
				},
			},
		},
	},
	unwrap: <T>(promise: Promise<T>) => promise,
}));

import {
	browserTimezone,
	createSchedule,
	deleteSchedule,
	isRunning,
	loadScheduleRuns,
	loadSchedules,
	needsAttention,
	RUNNING_POLL_MS,
	RUNS_PAGE,
	runSchedule,
	savedTimezone,
	schedules,
	schedulesError,
	timezoneOptions,
	updateSchedule,
} from "./api";

function makeSchedule(id: string, overrides: Partial<ScheduleView> = {}): ScheduleView {
	return {
		id,
		title: `Schedule ${id}`,
		prompt: "Summarize news",
		model: "openai/gpt-4o",
		web: "off",
		workspaceId: null,
		rule: { freq: "daily", hour: 9, minute: 0 },
		timezone: "UTC",
		notify: "failures_only",
		includeReplyEmail: false,
		enabled: true,
		pausedReason: null,
		nextRunAt: "2026-12-08T09:00:00Z",
		lastRunAt: null,
		lastRunStatus: null,
		needsReconnect: false,
		stats: { runCount: 0, successCount: 0, failureCount: 0, needsApprovalCount: 0, totalCostUsd: 0, totalCredits: 0 },
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		...overrides,
	};
}

function makeInput(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
	return {
		title: "Daily Digest",
		prompt: "Write a digest",
		model: "openai/gpt-4o",
		web: "search",
		workspaceId: null,
		rule: { freq: "daily", hour: 8, minute: 30 },
		timezone: "UTC",
		notify: "every_run",
		includeReplyEmail: true,
		...overrides,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

beforeEach(() => {
	schedules.value = undefined;
	schedulesError.value = "";
	savedTimezone.value = null;
	for (const fn of Object.values(mocks)) fn.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("web/schedules/api", () => {
	it("normalizes renamed browser timezones and builds sorted timezone options with in-use additions", () => {
		const origDateTimeFormat = Intl.DateTimeFormat;
		vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () {
			return {
				resolvedOptions: () => ({ timeZone: "Asia/Calcutta" }),
			} as unknown as Intl.DateTimeFormat;
		});
		expect(browserTimezone()).toBe("Asia/Kolkata");
		vi.mocked(Intl.DateTimeFormat).mockImplementation(origDateTimeFormat);

		const options = timezoneOptions("Custom/Test_Zone", null, undefined, "UTC");
		expect(options.some((opt) => opt.value === "Custom/Test_Zone" && opt.label === "Custom/Test Zone")).toBe(true);
		expect(options.some((opt) => opt.value === "Asia/Calcutta")).toBe(false);
		expect(options.some((opt) => opt.value === "Asia/Kolkata")).toBe(true);
		const values = options.map((opt) => opt.value);
		expect(values).toEqual([...values].sort());
	});

	it("loads schedules, ignores stale responses, and records errors for the newest load", async () => {
		const d1 = deferred<{ schedules: ScheduleView[]; timezone: string | null }>();
		const d2 = deferred<{ schedules: ScheduleView[]; timezone: string | null }>();
		mocks.get.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);

		const p1 = loadSchedules();
		const p2 = loadSchedules();

		const s2 = makeSchedule("s2");
		d2.resolve({ schedules: [s2], timezone: "America/New_York" });
		await p2;
		expect(schedules.value).toEqual([s2]);
		expect(savedTimezone.value).toBe("America/New_York");

		d1.resolve({ schedules: [makeSchedule("s1")], timezone: "UTC" });
		await p1;
		expect(schedules.value).toEqual([s2]);

		// Stale error ignored; newest error sets schedulesError
		const e1 = deferred<{ schedules: ScheduleView[]; timezone: string | null }>();
		const e2 = deferred<{ schedules: ScheduleView[]; timezone: string | null }>();
		mocks.get.mockReturnValueOnce(e1.promise).mockReturnValueOnce(e2.promise);

		const pe1 = loadSchedules();
		const pe2 = loadSchedules();
		e1.reject(new Error("Old error"));
		await expect(pe1).rejects.toThrow("Old error");
		expect(schedulesError.value).toBe("");

		e2.reject("non-error");
		await expect(pe2).rejects.toBe("non-error");
		expect(schedulesError.value).toBe("Your schedules could not load.");

		mocks.get.mockRejectedValueOnce(new Error("Server unavailable"));
		await expect(loadSchedules()).rejects.toThrow("Server unavailable");
		expect(schedulesError.value).toBe("Server unavailable");
	});

	it("creates, updates, deletes, loads runs, and triggers schedules", async () => {
		const created = makeSchedule("s1");
		mocks.post.mockResolvedValueOnce({ schedule: created });
		await expect(createSchedule(makeInput())).resolves.toEqual(created);
		expect(schedules.value).toEqual([created]);
		expect(savedTimezone.value).toBeTruthy();

		const updated = makeSchedule("s1", { title: "Updated" });
		mocks.onePatch.mockResolvedValueOnce({ schedule: updated });
		await expect(updateSchedule("s1", { title: "Updated" })).resolves.toEqual(updated);
		expect(schedules.value).toEqual([updated]);

		const run: ScheduleRunView = {
			id: "r1",
			scheduledFor: "2026-12-07T09:00:00Z",
			threadId: "t1",
			status: "done",
			error: null,
			startedAt: "2026-12-07T09:00:01Z",
			finishedAt: "2026-12-07T09:00:05Z",
			durationMs: 4000,
			costUsd: 0.01,
			credits: 1,
			reconnect: false,
		};
		const s2 = makeSchedule("s2");
		mocks.oneGet.mockResolvedValueOnce({ schedule: s2, runs: [run], nextOffset: 20 });
		await expect(loadScheduleRuns("s2")).resolves.toEqual({ runs: [run], nextOffset: 20 });
		expect(mocks.oneGet).toHaveBeenCalledWith({
			param: { id: "s2" },
			query: { limit: String(RUNS_PAGE), offset: "0" },
		});
		// Newly discovered schedule is prepended
		expect(schedules.value?.map((s) => s.id)).toEqual(["s2", "s1"]);

		mocks.oneRunPost.mockResolvedValueOnce({ run: { threadId: "thread-99" } });
		await expect(runSchedule("s2")).resolves.toBe("thread-99");

		mocks.oneDelete.mockResolvedValueOnce({});
		await deleteSchedule("s1");
		expect(schedules.value?.map((s) => s.id)).toEqual(["s2"]);
	});

	it("evaluates isRunning, needsAttention, and polling constants", () => {
		expect(RUNS_PAGE).toBe(20);
		expect(RUNNING_POLL_MS).toBe(2000);

		expect(isRunning(makeSchedule("1", { lastRunStatus: "claimed" }))).toBe(true);
		expect(isRunning(makeSchedule("2", { lastRunStatus: "started" }))).toBe(true);
		expect(isRunning(makeSchedule("3", { lastRunStatus: "done" }))).toBe(false);

		expect(needsAttention(makeSchedule("4", { enabled: false, pausedReason: "Out of credits" }))).toBe(true);
		expect(needsAttention(makeSchedule("5", { enabled: false, pausedReason: null }))).toBe(false);
		expect(needsAttention(makeSchedule("6", { enabled: true, lastRunStatus: "needs_approval" }))).toBe(true);
		expect(needsAttention(makeSchedule("7", { enabled: true, lastRunStatus: "done" }))).toBe(false);
	});
});
