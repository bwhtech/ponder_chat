<script setup lang="ts">
import { SidebarItem, SidebarLabel } from "frappe-ui";
import { sites } from "../account";
import { openSiteId } from "../workspaces/store";

/**
 * The sidebar's Frappe sites, above the workspaces (ChatsPanel.vue): one row for each site in
 * PONDER_FRAPPE_SITES, which opens it in a frame. Not drawn when no site is set up.
 * SiteRowsPlaceholder.vue draws the same rows while this chunk loads.
 */
defineProps<{ highlight: boolean }>();
const emit = defineEmits<{ select: [id: string] }>();
</script>

<template>
	<section v-if="sites.length" aria-label="Sites" class="space-y-0.5" data-slot="site-rows">
		<div class="flex h-7 items-center">
			<SidebarLabel class="[&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">Sites</SidebarLabel>
		</div>
		<SidebarItem
			v-for="site in sites"
			:key="site.id"
			class="!h-7 [@media(pointer:coarse)]:!h-11"
			:label="site.name"
			:active="highlight && openSiteId === site.id"
			@click="emit('select', site.id)"
		>
			<template #prefix><span class="lucide-layout-dashboard size-4 text-ink-gray-6" aria-hidden="true" /></template>
		</SidebarItem>
	</section>
</template>
