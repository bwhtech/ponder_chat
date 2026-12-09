<script setup lang="ts">
import { Skeleton } from "frappe-ui";

/** Schedules shaped like SchedulesPanel's rows while they load (SchedulesPanel.vue, settings/SettingsPlaceholder.vue). */
</script>

<template>
	<div class="divide-y divide-outline-gray-1" aria-busy="true" aria-label="Loading your schedules">
		<div v-for="n in 3" :key="n" class="py-3">
			<div class="flex h-[1lh] items-center text-base-medium"><Skeleton class="h-3.5 w-36 rounded-4" /></div>
			<div class="mt-1 flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-44 max-w-full rounded-4" /></div>
		</div>
	</div>
</template>
