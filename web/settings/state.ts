import { reactive } from "vue";

/**
 * Where Settings is: open or not, which tab, and which connector's or schedule's page. Kept here so
 * the chat (a connector that needs a new sign-in, a memory note under a reply) and the
 * account menu can open it.
 */
export type SettingsTab = "account" | "usage" | "memory" | "teams" | "connectors" | "schedules";

/** Settings' tabs, in the dialog's sidebar (SettingsModal.vue) and in its stand-in (SettingsPlaceholder.vue). */
export const SETTINGS_TABS: { value: SettingsTab; label: string; icon: string }[] = [
	{ value: "account", label: "Account", icon: "lucide-circle-user" },
	{ value: "usage", label: "Usage", icon: "lucide-gauge" },
	{ value: "memory", label: "Memory", icon: "lucide-brain" },
	{ value: "teams", label: "Teams", icon: "lucide-users-round" },
	{ value: "connectors", label: "Connectors", icon: "lucide-plug" },
	{ value: "schedules", label: "Schedules", icon: "lucide-calendar-clock" },
];

/** The Usage tab's first line, in the tab (UsagePanel.vue) and in its stand-in. */
export const USAGE_INTRO = "Your credits today, and what used them over the last 30 days.";

/** The Memory tab's first lines, in the tab (MemoryPanel.vue) and in its stand-in. */
export const MEMORY_INTRO =
	"Ponder remembers what you tell it about yourself, your work and how you like answers, and uses it in new chats so you don't have to repeat yourself. It never keeps passwords, contact details, ID numbers, health details, or what you say about other people.";

/** The Memory tab's own tabs, in the tab and in its stand-in. */
export const MEMORY_TABS = [
	{ value: "memories", label: "Memories" },
	{ value: "decisions", label: "Decisions" },
	{ value: "prompt", label: "How it decides" },
];

/** The Schedules tab's first line, in the tab (schedules/SchedulesPanel.vue) and in its stand-in. */
export const SCHEDULES_INTRO = "Prompts that Ponder runs for you, each in a new chat.";

/** `schedule` is a schedule's id, or "new" for the form of a new one (schedules/SchedulePage.vue). */
export const settings = reactive({ open: false, tab: "account" as SettingsTab, connector: null as string | null, schedule: null as string | null });

/** Opens Settings on a tab, and on the page of one connector or schedule when the tab is theirs. */
export function openSettings(tab: SettingsTab = "account", item: string | null = null) {
	Object.assign(settings, { open: true, tab, connector: tab === "connectors" ? item : null, schedule: tab === "schedules" ? item : null });
}
