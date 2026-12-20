<script setup lang="ts">
import { Button, SettingsContent, SettingsDialog, SettingsNavGroup, SettingsNavItem, SettingsPanel, SettingsSidebar } from "frappe-ui";
import { computed, onBeforeUnmount, watch } from "vue";
import { connectors, connectorsError, loadConnectors } from "../connectors/api";
import ConnectorPage from "../connectors/ConnectorPage.vue";
import ConnectorsPanel from "../connectors/ConnectorsPanel.vue";
import { isRunning, loadSchedules, needsAttention, RUNNING_POLL_MS, schedules, schedulesError } from "../schedules/api";
import SchedulePage from "../schedules/SchedulePage.vue";
import SchedulesPanel from "../schedules/SchedulesPanel.vue";
import AccountPanel from "./AccountPanel.vue";
import MemoryPanel from "./MemoryPanel.vue";
import TeamsPanel from "./TeamsPanel.vue";
import TrashPanel from "./TrashPanel.vue";
import { leaving, SETTINGS_TABS, settings, type SettingsTab } from "./state";
import UsagePanel from "./UsagePanel.vue";

/**
 * Settings: frappe-ui's SettingsDialog, as on /admin, with Account, Usage, Memory, Teams, Connectors, Schedules and Trash.
 * Cmd+Shift+, (Ctrl+Shift+,) opens it too. On a phone it fills the screen. A chat that a
 * memory came from opens in the page, and Settings closes.
 */
const emit = defineEmits<{ openThread: [id: string] }>();
const tab = computed({
	get: () => settings.tab,
	set: (value: string | number | undefined) =>
		leaving(() => {
			settings.tab = value as SettingsTab;
			settings.connector = null;
			settings.schedule = null;
		}),
});
const connector = computed(() => connectors.value?.find((each) => each.id === settings.connector));
const attention = computed(() => connectors.value?.filter((each) => each.status !== "connected").length ?? 0);
const scheduleAttention = computed(() => schedules.value?.filter(needsAttention).length ?? 0);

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

// The list loads when Settings opens, so a sign-in that ended elsewhere shows. When it
// fails, Connectors shows why, with Retry (connectorsError in connectors/api.ts).
watch(
	() => settings.open,
	(open) => {
		if (!open) return;
		void loadConnectors().catch(() => undefined);
		// The same for schedules: a paused one or a run that waits for approval shows its dot.
		void loadSchedules().catch(() => undefined);
	},
	{ immediate: true },
);

// While a schedule's run goes, Schedules loads the list again every few seconds, so its
// status, its credits and its page's run history follow the run to its end.
let poll: ReturnType<typeof setTimeout> | undefined;
watch(
	[() => settings.open && settings.tab === "schedules", schedules],
	([showing, list]) => {
		clearTimeout(poll);
		if (showing && list?.some(isRunning)) poll = setTimeout(() => void loadSchedules().catch(() => undefined), RUNNING_POLL_MS);
	},
);
onBeforeUnmount(() => clearTimeout(poll));
</script>

<template>
	<SettingsDialog :open="settings.open" v-model:tab="tab" @update:open="setOpen">
		<SettingsSidebar>
			<SettingsNavGroup label="Settings" class="[&>div:first-child]:text-xs-medium">
				<SettingsNavItem v-for="each in SETTINGS_TABS" :key="each.value" :value="each.value" class="!text-sm [@media(pointer:coarse)]:!h-11">
					<template #prefix><span :class="[each.icon, 'size-4 text-ink-gray-6']" aria-hidden="true" /></template>
					{{ each.label }}
					<template v-if="each.value === 'connectors'" #suffix>
						<span v-if="attention" class="size-2 rounded-full bg-surface-amber-7" role="img" :aria-label="`${attention} need attention`" />
					</template>
					<template v-else-if="each.value === 'schedules'" #suffix>
						<span v-if="scheduleAttention" class="size-2 rounded-full bg-surface-amber-7" role="img" :aria-label="`${scheduleAttention} need attention`" />
					</template>
				</SettingsNavItem>
			</SettingsNavGroup>
		</SettingsSidebar>
		<SettingsContent>
			<SettingsPanel value="account"><AccountPanel /></SettingsPanel>
			<SettingsPanel value="usage"><UsagePanel /></SettingsPanel>
			<SettingsPanel value="memory"><MemoryPanel @open-thread="openThread" /></SettingsPanel>
			<SettingsPanel value="teams"><TeamsPanel /></SettingsPanel>
			<SettingsPanel value="connectors">
				<ConnectorPage v-if="connector && !connectorsError" :key="connector.id" :connector="connector" />
				<ConnectorsPanel v-else />
			</SettingsPanel>
			<SettingsPanel value="schedules">
				<SchedulePage v-if="settings.schedule && !schedulesError" :key="settings.schedule" :id="settings.schedule" @open-thread="openThread" />
				<SchedulesPanel v-else />
			</SettingsPanel>
			<SettingsPanel value="trash"><TrashPanel /></SettingsPanel>
		</SettingsContent>
		<!-- Close. A phone has no backdrop to tap, since the dialog fills the screen (style.css). After the content, so the dialog does not open with focus on it. -->
		<Button data-slot="settings-close" class="absolute right-2 top-2 z-10 after:absolute after:inset-0 after:content-[''] sm:right-8 sm:top-9 [@media(pointer:coarse)]:after:-inset-2" variant="ghost" icon="lucide-x" aria-label="Close settings" @click="setOpen(false)" />
	</SettingsDialog>
</template>
