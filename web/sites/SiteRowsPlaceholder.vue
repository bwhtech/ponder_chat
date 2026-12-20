<script setup lang="ts">
import { sites } from "../account";

/** The sidebar's Frappe sites (SiteRows.vue) while the chats panel loads: the same label and rows, drawn without frappe-ui's sidebar code. */
</script>

<template>
	<div v-if="sites.length" class="space-y-0.5" data-slot="site-rows-placeholder">
		<div class="flex h-7 items-center pl-2"><h3 class="text-xs-medium leading-tighter text-ink-gray-6">Sites</h3></div>
		<div v-for="site in sites" :key="site.id" class="flex h-7 items-center rounded-4 pl-2 pr-6 text-ink-gray-6 [@media(pointer:coarse)]:h-11">
			<span class="lucide-layout-dashboard size-4 shrink-0" aria-hidden="true" />
			<span class="ml-2 truncate text-sm leading-tighter">{{ site.name }}</span>
		</div>
	</div>
</template>
