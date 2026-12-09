<script setup lang="ts">
import { computed } from "vue";
import { settings } from "../settings/state";
import { browserTimezone, savedTimezone, type ScheduleView } from "./api";
import { statusLine } from "./state";

/** One schedule in the list: its title and one line, when it runs or why it does not. The row opens its page. */
const props = defineProps<{ schedule: ScheduleView }>();
const line = computed(() => statusLine(props.schedule, savedTimezone.value ?? browserTimezone()));
</script>

<template>
	<!-- Pulled out by its padding, so the hover background reaches past the text and the text keeps the panel's edge. -->
	<div class="-mx-2">
		<button
			type="button"
			class="flex w-full items-center gap-3 rounded-4 px-2 py-3 text-left transition-colors duration-150 ease-out-strong hover:bg-surface-gray-1 motion-reduce:transition-none"
			:data-schedule="schedule.title"
			@click="settings.schedule = schedule.id"
		>
			<!-- w-0: the row takes the panel's width, so a long title truncates on a phone instead of widening Settings. -->
			<span class="w-0 min-w-0 flex-1">
				<span class="block truncate text-base-medium text-ink-gray-8">{{ schedule.title }}</span>
				<span class="mt-1 block truncate text-sm text-ink-gray-6" data-slot="schedule-line">
					<template v-if="line.state"><span :class="line.tone">{{ line.state }}</span> · </template>{{ line.rest }}
				</span>
			</span>
			<span class="lucide-chevron-right size-4 shrink-0 text-ink-gray-4" aria-hidden="true" />
		</button>
	</div>
</template>
