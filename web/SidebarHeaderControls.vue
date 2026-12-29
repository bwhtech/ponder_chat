<script setup lang="ts">
import { Button, Tooltip } from "frappe-ui";
import { nextTick, ref, watch } from "vue";
import { setSidebarCollapsed, sidebarCollapsed, sidebarShortcutLabel, sidebarToggleInstant } from "./sidebar";

/**
 * Top-left header controls revealed on wide screens when the sidebar is hidden: Open sidebar
 * and New chat. Enters and exits cleanly together without stagger or bounce; snaps immediately
 * when triggered via keyboard shortcut and hands focus across when the sidebar becomes inert.
 */
defineProps<{
	/** Inside an already-padded full-width header (DashboardPage), omit extra leading inset. */
	flush?: boolean;
}>();
const emit = defineEmits<{ newChat: [] }>();

const shortcut = sidebarShortcutLabel();
const root = ref<HTMLElement>();

watch(sidebarCollapsed, async (collapsed) => {
	if (!collapsed) return;
	const active = document.activeElement;
	if (active instanceof HTMLElement && active.closest('[data-slot="sidebar-slot"]') && active.matches(":focus-visible")) {
		await nextTick();
		root.value?.querySelector<HTMLButtonElement>('[data-slot="sidebar-expand"]')?.focus();
	}
});
</script>

<template>
	<div
		ref="root"
		data-slot="sidebar-header-controls"
		:data-state="sidebarCollapsed ? 'visible' : 'hidden'"
		:data-instant="sidebarToggleInstant ? 'true' : undefined"
		:data-flush="flush ? 'true' : undefined"
		:aria-hidden="!sidebarCollapsed || undefined"
		:inert="!sidebarCollapsed || undefined"
		class="hidden shrink-0 items-center md:flex"
	>
		<div class="flex items-center gap-0.5 py-1 pr-1.5" :class="flush ? 'pl-1' : 'pl-3'">
			<Tooltip :text="`Open sidebar (${shortcut})`">
				<Button
					variant="ghost"
					icon="lucide-panel-left-open"
					aria-label="Open sidebar"
					data-slot="sidebar-expand"
					class="sidebar-header-control !text-ink-gray-6"
					@click="setSidebarCollapsed(false)"
				/>
			</Tooltip>
			<Tooltip text="New chat">
				<Button
					variant="ghost"
					icon="lucide-square-pen"
					aria-label="New chat"
					data-slot="sidebar-collapsed-new-chat"
					class="sidebar-header-control !text-ink-gray-6"
					@click="emit('newChat')"
				/>
			</Tooltip>
		</div>
	</div>
</template>
