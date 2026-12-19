<script setup lang="ts">
import { SidebarItem, SidebarLabel } from "frappe-ui";
import { frappeSites } from "./api";
import { openDashboardSite } from "./state";

/**
 * The sidebar's Frappe sites, above the workspaces (ChatsPanel.vue): one row for each site
 * in PONDER_FRAPPE_SITES, which opens its dashboards. Not drawn when no site is set up.
 */
defineProps<{ highlight: boolean }>();
const emit = defineEmits<{ select: [site: string] }>();
</script>

<template>
	<section v-if="frappeSites?.length" aria-label="Dashboards" class="space-y-0.5 pb-2" data-slot="dashboard-rows">
		<div class="flex h-7 items-center">
			<SidebarLabel class="[&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">Dashboards</SidebarLabel>
		</div>
		<SidebarItem
			v-for="site in frappeSites"
			:key="site.id"
			class="!h-7 [@media(pointer:coarse)]:!h-11"
			:label="site.name"
			:active="highlight && openDashboardSite === site.id"
			@click="emit('select', site.id)"
		>
			<template #prefix><span class="lucide-layout-dashboard size-4 text-ink-gray-6" aria-hidden="true" /></template>
		</SidebarItem>
	</section>
</template>
