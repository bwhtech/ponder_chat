<script setup lang="ts">
import { Badge, Button, Skeleton } from "frappe-ui";
import { clockTime, when } from "../dates";
import EmptyState from "../EmptyState.vue";
import { count, credits } from "../numbers";
import type { ScheduleRunView } from "./api";
import { RUN_BADGES } from "./state";

/**
 * A schedule's runs, newest first (SchedulePage.vue): when each was due, its status, how
 * long it took, its credits, and why it failed or was skipped. A run with a chat opens it.
 * `runs` is undefined while the first page loads.
 */
defineProps<{ runs: ScheduleRunView[] | undefined; error: string; loading: boolean; more: boolean }>();
const emit = defineEmits<{ retry: []; more: []; openThread: [id: string] }>();

function duration(ms: number) {
	if (!Number.isFinite(ms)) return null;
	if (ms < 1000) return `${count(Math.round(ms))} ms`;
	const seconds = ms / 1000;
	if (seconds < 60) return `${count(Math.round(seconds * 10) / 10)} s`;
	const minutes = Math.floor(seconds / 60);
	return `${count(minutes)} min ${count(Math.round(seconds - minutes * 60))} s`;
}

/** "3 hours ago, 7:00 PM · 42 s · 1.2 credits". */
function meta(run: ScheduleRunView) {
	const parts = [`${when(run.scheduledFor)}, ${clockTime(run.scheduledFor)}`];
	const took = run.durationMs === null ? null : duration(run.durationMs);
	if (took) parts.push(took);
	if (run.credits !== null) parts.push(`${credits(run.credits)} credits`);
	return parts.join(" · ");
}
</script>

<template>
	<EmptyState v-if="error && !runs" icon="lucide-circle-alert" title="The runs could not load" :body="error" alert>
		<Button label="Try again" @click="emit('retry')" />
	</EmptyState>

	<div v-else-if="!runs" class="divide-y divide-outline-gray-1" aria-busy="true" aria-label="Loading the runs">
		<div v-for="n in 3" :key="n" class="py-2.5">
			<div class="flex h-[1lh] items-center text-base"><Skeleton class="h-3.5 w-24 rounded-4" /></div>
			<div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-56 max-w-full rounded-4" /></div>
		</div>
	</div>

	<p v-else-if="!runs.length" class="text-p-sm text-ink-gray-6">No runs yet. Run now to try it.</p>

	<template v-else>
		<ul class="divide-y divide-outline-gray-1" data-slot="schedule-runs">
			<li v-for="run in runs" :key="run.id">
				<component
					:is="run.threadId ? 'button' : 'div'"
					:type="run.threadId ? 'button' : undefined"
					class="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-start gap-3 rounded-4 px-2 py-2.5 text-left"
					:class="run.threadId && 'touch-target transition-colors duration-150 ease-out-strong hover:bg-surface-gray-1 motion-reduce:transition-none'"
					:aria-label="run.threadId ? `Open the chat of the run ${when(run.scheduledFor)}` : undefined"
					@click="run.threadId && emit('openThread', run.threadId)"
				>
					<div class="min-w-0 flex-1">
						<div class="flex min-w-0 items-center gap-2">
							<Badge :label="RUN_BADGES[run.status].label" :theme="RUN_BADGES[run.status].theme" variant="subtle" size="sm" class="shrink-0" />
							<p class="truncate text-sm text-ink-gray-6">{{ meta(run) }}</p>
						</div>
						<p v-if="run.error" class="mt-1 line-clamp-2 text-sm" :class="run.status === 'failed' ? 'text-ink-red-6' : 'text-ink-gray-6'">{{ run.error }}</p>
					</div>
					<span v-if="run.threadId" class="lucide-chevron-right mt-0.5 size-4 shrink-0 text-ink-gray-4" aria-hidden="true" />
				</component>
			</li>
		</ul>
		<p v-if="error" class="text-sm text-ink-red-6">{{ error }}</p>
		<Button v-if="more" label="Load more" :loading="loading" @click="emit('more')" />
	</template>
</template>
