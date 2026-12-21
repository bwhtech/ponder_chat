<script setup lang="ts">
import { Button } from "frappe-ui";
import { onBeforeUnmount, ref, watch } from "vue";
import { setSidebarCollapsed, sidebarCollapsed, sidebarShortcutLabel, sidebarToggleCount } from "./sidebar";

/**
 * Top-left header controls revealed on wide screens when the sidebar is hidden: Open sidebar
 * and New chat. Smoothly unfolds from the left edge where the sidebar tucked away, and plays
 * a subtle spring gulp on the expand icon when collapsed interactively (style.css).
 */
defineProps<{
	/** Inside an already-padded full-width header (DashboardPage), omit extra leading inset. */
	flush?: boolean;
}>();
const emit = defineEmits<{ newChat: [] }>();

const shortcut = sidebarShortcutLabel();
const gulping = ref(false);
let gulpTimer: ReturnType<typeof setTimeout> | undefined;

watch(sidebarToggleCount, () => {
	clearTimeout(gulpTimer);
	if (!sidebarCollapsed.value) {
		gulping.value = false;
		return;
	}
	gulping.value = true;
	gulpTimer = setTimeout(() => {
		gulping.value = false;
	}, 320);
});

onBeforeUnmount(() => clearTimeout(gulpTimer));
</script>

<template>
	<div
		data-slot="sidebar-header-controls"
		:data-state="sidebarCollapsed ? 'visible' : 'hidden'"
		:data-flush="flush ? 'true' : undefined"
		:aria-hidden="!sidebarCollapsed || undefined"
		:inert="!sidebarCollapsed || undefined"
		class="hidden shrink-0 items-center md:flex"
	>
		<div class="flex items-center gap-0.5" :class="flush ? undefined : 'pl-3'">
			<Button
				variant="ghost"
				icon="lucide-panel-left-open"
				aria-label="Open sidebar"
				:title="`Open sidebar (${shortcut})`"
				data-slot="sidebar-expand"
				:data-gulp="gulping ? 'true' : undefined"
				class="sidebar-header-control !text-ink-gray-6"
				style="--ctrl-delay: 35ms"
				@click="setSidebarCollapsed(false)"
			/>
			<Button
				variant="ghost"
				icon="lucide-square-pen"
				aria-label="New chat"
				title="New chat"
				data-slot="sidebar-collapsed-new-chat"
				class="sidebar-header-control !text-ink-gray-6"
				style="--ctrl-delay: 75ms"
				@click="emit('newChat')"
			/>
		</div>
	</div>
</template>
