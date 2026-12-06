<script setup lang="ts">
import { Skeleton } from "frappe-ui";

/** Schedules shaped like SchedulesPanel's rows while they load (SchedulesPanel.vue, settings/SettingsPlaceholder.vue). */
</script>

<template>
	<div class="divide-y divide-outline-gray-1" aria-busy="true" aria-label="Loading your schedules">
		<div v-for="n in 3" :key="n" class="flex items-center gap-3 py-3">
			<Skeleton class="size-8 rounded-4" />
			<div class="flex-1 space-y-1.5">
				<div class="flex h-[1lh] items-center text-base-medium"><Skeleton class="h-3.5 w-36 rounded-4" /></div>
				<div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-64 max-w-full rounded-4" /></div>
				<div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-48 max-w-full rounded-4" /></div>
			</div>
			<Skeleton class="h-7 w-16 rounded-4" />
		</div>
	</div>
</template>
