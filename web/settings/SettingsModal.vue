<script setup lang="ts">
import { Button, SettingsContent, SettingsDialog, SettingsPanel } from "frappe-ui";
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from "vue";
import { me } from "../account";
import { connectors, connectorsError, loadConnectors } from "../connectors/api";
import ConnectorPage from "../connectors/ConnectorPage.vue";
import ConnectorsPanel from "../connectors/ConnectorsPanel.vue";
import { isRunning, loadSchedules, needsAttention, RUNNING_POLL_MS, schedules, schedulesError } from "../schedules/api";
import SchedulePage from "../schedules/SchedulePage.vue";
import SchedulesPanel from "../schedules/SchedulesPanel.vue";
import AccountPanel from "./AccountPanel.vue";
import McpServerPanel from "./McpServerPanel.vue";
import MemoryPanel from "./MemoryPanel.vue";
import SettingsSearchSidebar from "./SettingsSearchSidebar.vue";
import { ALL_SETTINGS_TABS, ADMIN_ORG_TABS, ADMIN_SYSTEM_TABS, isOrgAdminTab, leaving, settings, type SettingsTab } from "./state";
import TeamsPanel from "./TeamsPanel.vue";
import TrashPanel from "./TrashPanel.vue";
import UsagePanel from "./UsagePanel.vue";

/**
 * Unified SettingsDialog: Personal settings for everyone, inline team management for team
 * admins, and Organization + System tabs for org admins — with a pinned search bar above
 * the sidebar. Cmd+Shift+, (Ctrl+Shift+,) opens it. Admin views load lazily so non-admins
 * never pay for admin charts or CodeMirror.
 */
const emit = defineEmits<{ openThread: [id: string] }>();

const AdminPanelHost = defineAsyncComponent(() => import("./AdminPanelHost.vue"));
const AdminGuide = defineAsyncComponent(() => import("../admin/components/AdminGuide.vue"));
const adminScope = computed(() => me.value?.user.adminScope ?? null);
const isOrgAdmin = computed(() => adminScope.value === "org");
const mcpEnabled = computed(() => me.value?.mcp?.enabled === true);
const guideArea = ref<"org" | "team">();
const guideExpanded = ref(true);

watch(
	[() => settings.open, () => me.value?.guide, adminScope, () => settings.tab],
	([open, area, scope, currentTab]) => {
		if (!open || !area || area !== scope) guideArea.value = undefined;
		else if (currentTab === (area === "team" ? "teams" : "overview")) guideArea.value = area;
	},
	{ immediate: true },
);

// Sidebar counts for org admins (lazy-fetched from /api/admin/summary only for org admins).
const pendingRequests = ref(0);
const invitedCount = ref(0);

async function loadAdminSummary() {
	if (!isOrgAdmin.value) return;
	try {
		const { counts, refreshCounts } = await import("../admin/store");
		await refreshCounts();
		pendingRequests.value = counts.pendingRequests;
		invitedCount.value = counts.invited;
	} catch {
		// Offline or server error: keep the last known counts.
	}
}

const tab = computed({
	get: () => settings.tab,
	set: (value: string | number | undefined) => {
		const next = value as SettingsTab;
		if (!next || next === settings.tab) return;
		if (isOrgAdminTab(next) && !isOrgAdmin.value) return;
		if (next === "mcp-server" && !mcpEnabled.value) return;
		leaving(() => {
			settings.tab = next;
			settings.connector = null;
			settings.schedule = null;
			settings.person = null;
			settings.team = null;
			settings.skill = null;
			settings.activityPerson = null;
		});
	},
});

const connector = computed(() => connectors.value?.find((each) => each.id === settings.connector));
const attention = computed(() => connectors.value?.filter((each) => each.status !== "connected").length ?? 0);
const scheduleAttention = computed(() => schedules.value?.filter(needsAttention).length ?? 0);
const adminTabs = computed(() => (isOrgAdmin.value ? [...ADMIN_ORG_TABS, ...ADMIN_SYSTEM_TABS] : []));
const mobileNavOpen = ref(false);
const activeTabLabel = computed(() => ALL_SETTINGS_TABS.find((item) => item.value === settings.tab)?.label ?? "Settings");

function selectFromSidebar(next: SettingsTab) {
	if (next === settings.tab) {
		mobileNavOpen.value = false;
		return;
	}
	tab.value = next;
	mobileNavOpen.value = false;
}

function openThread(id: string) {
	leaving(() => {
		settings.open = false;
		emit("openThread", id);
	});
}

/** Closing asks a page with unsaved edits first (state.ts, leaveGuard). */
function setOpen(open: boolean) {
	if (open) settings.open = true;
	else leaving(() => (settings.open = false));
}

watch(
	() => settings.open,
	(open) => {
		if (!open) mobileNavOpen.value = false;
	},
);

// Guard against a caller landing on an org or MCP tab they cannot access (e.g., via stale URL param).
watch(
	[() => settings.open, () => settings.tab, isOrgAdmin, mcpEnabled],
	([open, currentTab, org, canMcp]) => {
		if (!open) return;
		if ((!org && isOrgAdminTab(currentTab)) || (currentTab === "mcp-server" && !canMcp)) settings.tab = "account";
	},
	{ immediate: true },
);

// The list loads when Settings opens, so a sign-in that ended elsewhere shows. When it
// fails, Connectors shows why, with Retry (connectorsError in connectors/api.ts).
watch(
	() => settings.open,
	(open) => {
		if (!open) return;
		void loadConnectors().catch(() => undefined);
		// The same for schedules: a paused one or a run that waits for approval shows its dot.
		void loadSchedules().catch(() => undefined);
		if (isOrgAdmin.value) void loadAdminSummary();
	},
	{ immediate: true },
);

// While a schedule's run goes, Schedules loads the list again every few seconds, so its
// status, its credits and its page's run history follow the run to its end.
let poll: ReturnType<typeof setTimeout> | undefined;
watch([() => settings.open && settings.tab === "schedules", schedules], ([showing, list]) => {
	clearTimeout(poll);
	if (showing && list?.some(isRunning)) poll = setTimeout(() => void loadSchedules().catch(() => undefined), RUNNING_POLL_MS);
});
onBeforeUnmount(() => clearTimeout(poll));
</script>

<template>
	<SettingsDialog :open="settings.open" v-model:tab="tab" @update:open="setOpen">
		<!-- Compact mobile top bar (< 768px): full-height panel switcher + close button, zero overlap with search or headers. -->
		<div data-slot="settings-mobile-bar" class="flex h-12 shrink-0 items-center justify-between border-b border-outline-gray-1 bg-surface-base px-2 md:hidden">
			<Button
				data-slot="settings-mobile-nav-toggle"
				variant="ghost"
				class="touch-target"
				:icon-left="mobileNavOpen ? 'lucide-chevron-left' : 'lucide-panel-left'"
				:label="mobileNavOpen ? activeTabLabel : 'All settings'"
				:aria-expanded="mobileNavOpen"
				@click="mobileNavOpen = !mobileNavOpen"
			/>
			<Button data-slot="settings-close-mobile" class="touch-target" variant="ghost" icon="lucide-x" aria-label="Close settings" @click="setOpen(false)" />
		</div>

		<SettingsSearchSidebar
			:open="settings.open"
			:admin-scope="adminScope"
			:mcp-enabled="mcpEnabled"
			:connector-attention="attention"
			:schedule-attention="scheduleAttention"
			:pending-requests="pendingRequests"
			:invited-count="invitedCount"
			:class="mobileNavOpen ? 'flex min-h-0 flex-1 md:flex-none' : 'hidden md:flex'"
			@select="selectFromSidebar"
		/>
		<SettingsContent :class="mobileNavOpen ? 'hidden md:flex' : 'flex'">
			<SettingsPanel value="account"><AccountPanel /></SettingsPanel>
			<SettingsPanel value="usage"><UsagePanel /></SettingsPanel>
			<SettingsPanel value="memory"><MemoryPanel @open-thread="openThread" /></SettingsPanel>
			<SettingsPanel value="teams">
				<AdminPanelHost v-if="settings.team && adminScope" tab="teams" />
				<TeamsPanel v-else />
			</SettingsPanel>
			<SettingsPanel value="connectors">
				<ConnectorPage v-if="connector && !connectorsError" :key="connector.id" :connector="connector" />
				<ConnectorsPanel v-else />
			</SettingsPanel>
			<SettingsPanel v-if="mcpEnabled" value="mcp-server"><McpServerPanel /></SettingsPanel>
			<SettingsPanel value="schedules">
				<SchedulePage v-if="settings.schedule && !schedulesError" :key="settings.schedule" :id="settings.schedule" @open-thread="openThread" />
				<SchedulesPanel v-else />
			</SettingsPanel>
			<SettingsPanel value="trash"><TrashPanel /></SettingsPanel>

			<SettingsPanel v-for="adminTab in adminTabs" :key="adminTab.value" :value="adminTab.value">
				<AdminPanelHost :tab="adminTab.value" />
			</SettingsPanel>
		</SettingsContent>
		<!-- Desktop close (>= 768px). Placed after content so the dialog does not open with focus on it. -->
		<Button
			data-slot="settings-close"
			class="absolute right-5 top-3 z-20 hidden md:inline-flex"
			variant="ghost"
			icon="lucide-x"
			aria-label="Close settings"
			@click="setOpen(false)"
		/>
		<AdminGuide v-if="guideArea" :key="guideArea" v-model:expanded="guideExpanded" :area="guideArea" />
	</SettingsDialog>
</template>
