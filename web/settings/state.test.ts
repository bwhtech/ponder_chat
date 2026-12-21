import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	leaveGuard,
	leaving,
	MEMORY_INTRO,
	MEMORY_TABS,
	openSettings,
	SCHEDULES_INTRO,
	settings,
	SETTINGS_TABS,
	USAGE_INTRO,
} from "./state";

beforeEach(() => {
	Object.assign(settings, { open: false, tab: "account", connector: null, schedule: null });
	leaveGuard.value = null;
});

describe("web/settings/state", () => {
	it("exposes settings tabs and intro constants", () => {
		expect(SETTINGS_TABS.map((t) => t.value)).toEqual(["account", "usage", "memory", "teams", "connectors", "schedules", "trash"]);
		expect(MEMORY_TABS.map((t) => t.value)).toEqual(["memories", "decisions", "prompt"]);
		expect(USAGE_INTRO).toContain("credits");
		expect(MEMORY_INTRO).toContain("Ponder remembers");
		expect(SCHEDULES_INTRO).toContain("Prompts");
	});

	it("openSettings updates tab and scopes item to connectors or schedules only", () => {
		openSettings();
		expect(settings).toEqual({ open: true, tab: "account", connector: null, schedule: null });

		openSettings("connectors", "conn-1");
		expect(settings).toEqual({ open: true, tab: "connectors", connector: "conn-1", schedule: null });

		openSettings("schedules", "sched-9");
		expect(settings).toEqual({ open: true, tab: "schedules", connector: null, schedule: "sched-9" });

		openSettings("memory", "ignored-item");
		expect(settings).toEqual({ open: true, tab: "memory", connector: null, schedule: null });
	});

	it("leaving invokes callback directly when unguarded and delegates when leaveGuard is set", () => {
		const leave = vi.fn();
		leaving(leave);
		expect(leave).toHaveBeenCalledTimes(1);

		const guard = vi.fn();
		leaveGuard.value = guard;
		leaving(leave);
		expect(guard).toHaveBeenCalledWith(leave);
		expect(leave).toHaveBeenCalledTimes(1);
	});
});
