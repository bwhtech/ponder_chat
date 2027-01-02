import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import {
	ADMIN_ORG_TABS,
	ADMIN_SYSTEM_TABS,
	ALL_SETTINGS_TABS,
	CONNECTORS_INTRO,
	isOrgAdminTab,
	leaveGuard,
	leaving,
	matchSettingsTab,
	MCP_SERVER_INTRO,
	MEMORY_INTRO,
	MEMORY_TABS,
	openAdminPath,
	openSettings,
	SCHEDULES_INTRO,
	settings,
	SETTINGS_TABS,
	USAGE_INTRO,
} from "./state";

const emptyDetails = {
	connector: null,
	schedule: null,
	person: null,
	team: null,
	skill: null,
	activityPerson: null,
};

beforeEach(() => {
	Object.assign(settings, { open: false, tab: "account", ...emptyDetails });
	leaveGuard.value = null;
	setAppName(DEFAULT_APP_NAME);
});

afterEach(() => {
	setAppName(DEFAULT_APP_NAME);
});

describe("web/settings/state", () => {
	it("exposes personal, organization, and system tabs plus intro constants", () => {
		expect(SETTINGS_TABS.map((t) => t.value)).toEqual(["account", "usage", "memory", "teams", "connectors", "mcp-server", "schedules", "trash"]);
		expect(ADMIN_ORG_TABS.map((t) => t.value)).toEqual(["overview", "requests", "people", "org-teams", "skills", "tools", "workspaces", "activity"]);
		expect(ADMIN_SYSTEM_TABS.map((t) => t.value)).toEqual(["general", "branding", "sign-in", "email"]);
		expect(ALL_SETTINGS_TABS).toHaveLength(20);
		expect(isOrgAdminTab("overview")).toBe(true);
		expect(isOrgAdminTab("email")).toBe(true);
		expect(isOrgAdminTab("account")).toBe(false);
		expect(isOrgAdminTab("mcp-server")).toBe(false);

		expect(MEMORY_TABS.map((t) => t.value)).toEqual(["memories", "decisions", "prompt"]);
		expect(USAGE_INTRO).toContain("credits");
		expect(MEMORY_INTRO.value).toContain("Ponder remembers");
		expect(CONNECTORS_INTRO.value).toContain("Apps that Ponder can use for you.");
		expect(MCP_SERVER_INTRO.value).toContain("to Ponder using OAuth 2.1.");
		expect(SCHEDULES_INTRO.value).toContain("Prompts that Ponder runs at set times.");

		setAppName("BWH AI");
		expect(MEMORY_INTRO.value).toContain("BWH AI remembers");
		expect(CONNECTORS_INTRO.value).toContain("Apps that BWH AI can use for you.");
		expect(MCP_SERVER_INTRO.value).toContain("to BWH AI using OAuth 2.1.");
		expect(SCHEDULES_INTRO.value).toContain("Prompts that BWH AI runs at set times.");
	});

	it("matchSettingsTab matches labels and inner-setting keywords", () => {
		const emailTab = ADMIN_SYSTEM_TABS.find((t) => t.value === "email");
		if (emailTab === undefined) throw new Error("Expected email tab");
		expect(matchSettingsTab(emailTab, "")).toEqual({ matched: true, hint: "" });
		expect(matchSettingsTab(emailTab, "ema")).toEqual({ matched: true, hint: "" });
		expect(matchSettingsTab(emailTab, "smtp")).toEqual({ matched: true, hint: "smtp" });
		expect(matchSettingsTab(emailTab, "nonexistent")).toEqual({ matched: false, hint: "" });

		const mcpTab = SETTINGS_TABS.find((t) => t.value === "mcp-server");
		if (mcpTab === undefined) throw new Error("Expected mcp-server tab");
		expect(matchSettingsTab(mcpTab, "claude")).toEqual({ matched: true, hint: "claude" });
	});

	it("openSettings updates tab and scopes item to the matching detail field", () => {
		openSettings();
		expect(settings).toEqual({ open: true, tab: "account", ...emptyDetails });

		openSettings("connectors", "conn-1");
		expect(settings).toEqual({ open: true, tab: "connectors", ...emptyDetails, connector: "conn-1" });

		openSettings("schedules", "sched-9");
		expect(settings).toEqual({ open: true, tab: "schedules", ...emptyDetails, schedule: "sched-9" });

		openSettings("people", "u-42");
		expect(settings).toEqual({ open: true, tab: "people", ...emptyDetails, person: "u-42" });

		openSettings("org-teams", "t-7");
		expect(settings).toEqual({ open: true, tab: "org-teams", ...emptyDetails, team: "t-7" });

		openSettings("skills", "12");
		expect(settings).toEqual({ open: true, tab: "skills", ...emptyDetails, skill: "12" });

		openSettings("activity", "u-42");
		expect(settings).toEqual({ open: true, tab: "activity", ...emptyDetails, activityPerson: "u-42" });

		openSettings("memory", "ignored-item");
		expect(settings).toEqual({ open: true, tab: "memory", ...emptyDetails });
	});

	it("openAdminPath maps admin routes into unified settings state", () => {
		openAdminPath("/requests");
		expect(settings.tab).toBe("requests");

		openAdminPath("/people/user%201");
		expect(settings.tab).toBe("people");
		expect(settings.person).toBe("user 1");

		openAdminPath("/teams/team-1", "team");
		expect(settings.tab).toBe("teams");
		expect(settings.team).toBe("team-1");

		openAdminPath("/teams/team-1", "org");
		expect(settings.tab).toBe("org-teams");
		expect(settings.team).toBe("team-1");

		openAdminPath("/skills/9");
		expect(settings.tab).toBe("skills");
		expect(settings.skill).toBe("9");

		openAdminPath({ path: "/activity", query: { person: "u-5" } });
		expect(settings.tab).toBe("activity");
		expect(settings.activityPerson).toBe("u-5");

		openAdminPath("/settings");
		expect(settings.tab).toBe("general");

		openAdminPath("/tools");
		expect(settings.tab).toBe("tools");

		openAdminPath("/workspaces");
		expect(settings.tab).toBe("workspaces");

		openAdminPath("/");
		expect(settings.tab).toBe("overview");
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
