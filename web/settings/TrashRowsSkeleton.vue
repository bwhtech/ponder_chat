<script setup lang="ts">
import { Skeleton } from "frappe-ui";

/** Rows shaped like the trash's while it loads: a chat's title, then when it is deleted for good (TrashPanel.vue, SettingsPlaceholder.vue). */
</script>

<template>
	<ul class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2" aria-busy="true" aria-label="Loading the trash">
		<li v-for="width in ['w-3/5', 'w-2/5', 'w-1/2']" :key="width" class="flex items-center gap-3 px-3 py-2.5">
			<div class="min-w-0 flex-1 space-y-1">
				<div class="flex h-[1lh] items-center text-p-base"><Skeleton :class="['h-4 rounded-4', width]" /></div>
				<div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-36 rounded-4" /></div>
			</div>
			<Skeleton class="h-7 w-16 rounded-4" />
			<Skeleton class="size-7 rounded-4" />
		</li>
	</ul>
</template>
