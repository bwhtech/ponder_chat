import { computed, reactive, shallowRef } from "vue";
import { brandName } from "../brand";

/**
 * Where Settings is: open or not, which tab, and which detail page (connector, schedule,
 * person, team, skill, or activity filter). Kept here so the chat (a connector that needs a
 * new sign-in, a memory note under a reply, the credits meter) and the account menu can open it.
 */
export type PersonalSettingsTab = "account" | "usage" | "memory" | "teams" | "connectors" | "schedules" | "trash";
export type AdminOrgSettingsTab = "overview" | "requests" | "people" | "org-teams" | "skills" | "workspaces" | "activity";
export type AdminSystemSettingsTab = "general" | "branding" | "sign-in" | "email";
export type SettingsTab = PersonalSettingsTab | AdminOrgSettingsTab | AdminSystemSettingsTab;

export interface SettingsTabMeta<T extends SettingsTab = SettingsTab> {
	value: T;
	label: string;
	icon: string;
	keywords: readonly string[];
}

/** Personal settings tabs, always visible to every signed-in user. */
export const SETTINGS_TABS: SettingsTabMeta<PersonalSettingsTab>[] = [
	{ value: "account", label: "Account", icon: "lucide-circle-user", keywords: ["profile", "email", "sign out", "logout"] },
	{ value: "usage", label: "Usage", icon: "lucide-gauge", keywords: ["credits", "limit", "refill", "quota", "charts", "spend"] },
	{ value: "memory", label: "Memory", icon: "lucide-brain", keywords: ["remember", "notes", "decisions", "preferences", "prompt"] },
	{ value: "teams", label: "Teams", icon: "lucide-users-round", keywords: ["members", "group", "team admin", "my teams"] },
	{ value: "connectors", label: "Connectors", icon: "lucide-plug", keywords: ["apps", "mcp", "integrations", "oauth", "reconnect"] },
	{ value: "schedules", label: "Schedules", icon: "lucide-calendar-clock", keywords: ["cron", "digest", "automated prompts", "recurring", "runs"] },
	{ value: "trash", label: "Trash", icon: "lucide-trash-2", keywords: ["deleted", "restore", "removed chats", "30 days"] },
];

/** Organization management tabs, unlocked for org admins inside the unified settings dialog. */
export const ADMIN_ORG_TABS: SettingsTabMeta<AdminOrgSettingsTab>[] = [
	{ value: "overview", label: "Overview", icon: "lucide-chart-column", keywords: ["dashboard", "analytics", "active people", "cost", "feedback", "system spend", "charts"] },
	{ value: "requests", label: "Requests", icon: "lucide-inbox", keywords: ["credits", "approval", "pending", "grant", "out of credits"] },
	{ value: "people", label: "Users", icon: "lucide-user-round", keywords: ["people", "invite", "members", "admins", "banned", "roles", "credits"] },
	{ value: "org-teams", label: "Teams", icon: "lucide-users-round", keywords: ["organization teams", "groups", "new team", "team admins", "members"] },
	{ value: "skills", label: "Skills", icon: "lucide-sparkles", keywords: ["instructions", "markdown", "automatic", "prompts", "editor"] },
	{ value: "workspaces", label: "Workspaces", icon: "lucide-layers", keywords: ["documents", "indexing", "dashboards", "sources", "org workspaces"] },
	{ value: "activity", label: "Activity", icon: "lucide-history", keywords: ["audit", "log", "events", "history", "changes"] },
];

/** Organization system configuration tabs, unlocked for org admins inside the unified settings dialog. */
export const ADMIN_SYSTEM_TABS: SettingsTabMeta<AdminSystemSettingsTab>[] = [
	{ value: "general", label: "General", icon: "lucide-settings", keywords: ["daily credit limit", "openrouter", "api key", "default model", "suggestions", "timezone"] },
	{ value: "branding", label: "Branding", icon: "lucide-palette", keywords: ["app name", "logo", "white label", "title"] },
	{ value: "sign-in", label: "Sign-in", icon: "lucide-key-round", keywords: ["auth", "sso", "microsoft", "entra", "magic link", "login", "email sign-in"] },
	{ value: "email", label: "Email", icon: "lucide-mail", keywords: ["smtp", "outlook", "gmail", "outgoing mail", "sender", "invites"] },
];

export const ALL_SETTINGS_TABS: SettingsTabMeta[] = [...SETTINGS_TABS, ...ADMIN_ORG_TABS, ...ADMIN_SYSTEM_TABS];

export function isOrgAdminTab(tab: SettingsTab): tab is AdminOrgSettingsTab | AdminSystemSettingsTab {
	return ADMIN_ORG_TABS.some((item) => item.value === tab) || ADMIN_SYSTEM_TABS.some((item) => item.value === tab);
}

/** Match a settings tab by title or inner-setting keyword; returns the matched keyword hint when matched via keywords. */
export function matchSettingsTab(tab: SettingsTabMeta, rawQuery: string): { matched: boolean; hint: string } {
	const query = rawQuery.trim().toLowerCase();
	if (!query) return { matched: true, hint: "" };
	if (tab.label.toLowerCase().includes(query)) return { matched: true, hint: "" };
	const hit = tab.keywords.find((keyword) => keyword.toLowerCase().includes(query));
	return hit ? { matched: true, hint: hit } : { matched: false, hint: "" };
}

/** The Usage tab's first line, in the tab (UsagePanel.vue) and in its stand-in. */
export const USAGE_INTRO = "Your credits today, and what used them over the last 30 days.";

/** The Memory tab's first lines, in the tab (MemoryPanel.vue) and in its stand-in. */
export const MEMORY_INTRO = computed(
	() =>
		`${brandName.value} remembers what you tell it about yourself, your work and how you like answers, and uses it in new chats so you don't have to repeat yourself. It never keeps passwords, contact details, ID numbers, health details, or what you say about other people.`,
);

/** The Memory tab's own tabs, in the tab and in its stand-in. */
export const MEMORY_TABS = [
	{ value: "memories", label: "Memories" },
	{ value: "decisions", label: "Decisions" },
	{ value: "prompt", label: "How it decides" },
];

/** The Trash tab's first line, in the tab (TrashPanel.vue) and in its stand-in. */
export const TRASH_INTRO = "Deleted chats stay here for 30 days.";

/** The Connectors tab's first line, in the tab (connectors/ConnectorsPanel.vue) and in its stand-in. */
export const CONNECTORS_INTRO = computed(() => `Apps that ${brandName.value} can use for you.`);

/** The Schedules tab's first line, in the tab (schedules/SchedulesPanel.vue) and in its stand-in. */
export const SCHEDULES_INTRO = computed(() => `Prompts that ${brandName.value} runs at set times.`);

/** `schedule` is a schedule's id, or "new" for the form of a new one (schedules/SchedulePage.vue). */
export const settings = reactive({
	open: false,
	tab: "account" as SettingsTab,
	connector: null as string | null,
	schedule: null as string | null,
	person: null as string | null,
	team: null as string | null,
	skill: null as string | null,
	activityPerson: null as string | null,
});

/** Opens Settings on a tab, and on the detail page of one item when the tab supports it. */
export function openSettings(tab: SettingsTab = "account", item: string | null = null) {
	Object.assign(settings, {
		open: true,
		tab,
		connector: tab === "connectors" ? item : null,
		schedule: tab === "schedules" ? item : null,
		person: tab === "people" ? item : null,
		team: tab === "teams" || tab === "org-teams" ? item : null,
		skill: tab === "skills" ? item : null,
		activityPerson: tab === "activity" ? item : null,
	});
}

/**
 * Navigates to an admin route path (e.g. "/people/u1", "/teams/t1", "/requests",
 * "/activity?person=u1") inside the unified Settings dialog.
 */
export function openAdminPath(target: string | { path?: string; query?: Record<string, unknown> }, scope: "org" | "team" | null = "org") {
	const rawPath = typeof target === "string" ? target : (target.path ?? "/");
	const [pathnamePart, searchPart] = rawPath.split("?");
	const pathname = (pathnamePart || "/").replace(/^\/admin(?=\/|$)/, "") || "/";
	const query = new URLSearchParams(searchPart ?? "");
	if (typeof target === "object" && target.query) {
		for (const [key, value] of Object.entries(target.query)) {
			if (typeof value === "string") query.set(key, value);
		}
	}

	if (pathname === "/requests") return openSettings("requests");
	if (pathname === "/people") return openSettings("people");
	if (pathname.startsWith("/people/")) return openSettings("people", decodeURIComponent(pathname.slice("/people/".length)));
	if (pathname === "/teams") return openSettings(scope === "team" ? "teams" : "org-teams");
	if (pathname.startsWith("/teams/")) return openSettings(scope === "team" ? "teams" : "org-teams", decodeURIComponent(pathname.slice("/teams/".length)));
	if (pathname === "/skills") return openSettings("skills");
	if (pathname.startsWith("/skills/")) return openSettings("skills", decodeURIComponent(pathname.slice("/skills/".length)));
	if (pathname === "/workspaces") return openSettings("workspaces");
	if (pathname === "/activity") return openSettings("activity", query.get("person"));
	if (pathname === "/settings") return openSettings("general");
	return openSettings("overview");
}

/**
 * A page with unsaved edits (schedules/SchedulePage.vue, admin EmailPanel/SkillEdit) sets this.
 * Settings asks it before leaving the page: another tab, a run's chat, or closing. It calls
 * `leave` at once, or after the person agrees to drop the edits.
 */
export const leaveGuard = shallowRef<((leave: () => void) => void) | null>(null);
export const leaving = (leave: () => void) => (leaveGuard.value ? leaveGuard.value(leave) : leave());
