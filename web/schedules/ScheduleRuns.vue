<script setup lang="ts">
import { Button, Skeleton } from "frappe-ui";
import { dayAndTime } from "../dates";
import EmptyState from "../EmptyState.vue";
import { credits } from "../numbers";
import type { ScheduleRunView } from "./api";
import { RUN_STATUS } from "./state";

/**
 * A schedule's runs, newest first (SchedulePage.vue): when each was due and its credits.
 * A run that is not simply done says so under its time, with why it failed or was skipped.
 * A run with a chat opens it. `runs` is undefined while the first page loads.
 */
defineProps<{ runs: ScheduleRunView[] | undefined; error: string; loading: boolean; more: boolean }>();
const emit = defineEmits<{ retry: []; more: []; openThread: [id: string] }>();

/** Why a run is not simply done: its error, which says it failed or was skipped, else its status in a word. Nothing for a run that is done. */
function note(run: ScheduleRunView) {
	return run.error || RUN_STATUS[run.status].label;
}
</script>

<template>
	<EmptyState v-if="error && !runs" icon="lucide-circle-alert" title="The runs could not load" :body="error" alert>
		<Button label="Try again" class="touch-target" @click="emit('retry')" />
	</EmptyState>

	<div v-else-if="!runs" class="divide-y divide-outline-gray-1" aria-busy="true" aria-label="Loading the runs">
		<div v-for="n in 3" :key="n" class="py-2.5"><div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-32 rounded-4" /></div></div>
	</div>

	<p v-else-if="!runs.length" class="text-p-sm text-ink-gray-6">No runs yet.</p>

	<template v-else>
		<ul class="divide-y divide-outline-gray-1" data-slot="schedule-runs">
			<li v-for="run in runs" :key="run.id">
				<div class="-mx-2">
				<component
					:is="run.threadId ? 'button' : 'div'"
					:type="run.threadId ? 'button' : undefined"
					class="flex w-full items-center gap-3 rounded-4 px-2 py-2.5 text-left [@media(pointer:coarse)]:min-h-11"
					:class="run.threadId && 'transition-colors duration-150 ease-out-strong hover:bg-surface-gray-1 motion-reduce:transition-none'"
					:aria-label="run.threadId ? `Open the chat of the run of ${dayAndTime(run.scheduledFor)}` : undefined"
					@click="run.threadId && emit('openThread', run.threadId)"
				>
					<span class="w-0 min-w-0 flex-1">
						<span class="block truncate text-sm text-ink-gray-8">{{ dayAndTime(run.scheduledFor) }}</span>
						<span v-if="note(run)" class="mt-0.5 block text-p-sm" :class="RUN_STATUS[run.status].tone" data-slot="run-note">{{ note(run) }}</span>
					</span>
					<span v-if="run.credits" class="shrink-0 text-sm text-ink-gray-6">{{ credits(run.credits) }} credits</span>
					<!-- A fixed lane, so the credits line up whether or not the run has a chat. -->
					<span class="size-4 shrink-0 text-ink-gray-4" :class="run.threadId && 'lucide-chevron-right'" aria-hidden="true" />
				</component>
				</div>
			</li>
		</ul>
		<p v-if="error" class="text-sm text-ink-red-6">{{ error }}</p>
		<Button v-if="more" label="Load more" class="touch-target" :loading="loading" @click="emit('more')" />
	</template>
</template>
