<script setup lang="ts">
import { Badge, Button } from "frappe-ui";
import { computed, ref } from "vue";
import { settings } from "../settings/state";
import { toast } from "../toasts";
import { updateSchedule, type ScheduleView } from "./api";
import { runNow } from "./run-now";
import { badgeOf, cadenceText, lastRunText, nextRunText, rollupText } from "./state";

/**
 * One schedule in the list: its title, when it runs, its next run, its state, its last run
 * and its last 30 days, Run now, and Pause or Resume.
 */
const props = defineProps<{ schedule: ScheduleView }>();
const s = computed(() => props.schedule);
const open = () => (settings.schedule = s.value.id);
const badge = computed(() => badgeOf(s.value));
const meta = computed(() => (s.value.enabled ? `${cadenceText(s.value)} · ${nextRunText(s.value)}` : cadenceText(s.value)));
const runs = computed(() => [lastRunText(s.value), rollupText(s.value)].filter(Boolean).join(" · "));
const resumable = computed(() => !(s.value.rule.freq === "once" && s.value.lastRunAt));

const saving = ref(false);
const running = ref(false);
async function run() {
	running.value = true;
	await runNow(s.value);
	running.value = false;
}
async function setEnabled(enabled: boolean) {
	saving.value = true;
	try {
		await updateSchedule(s.value.id, { enabled });
		toast.success(enabled ? `Resumed “${s.value.title}”` : `Paused “${s.value.title}”`);
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Not saved.");
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<div class="flex items-center gap-3 py-3" :data-schedule="s.title">
		<!-- w-0: the row takes the panel's width, so a long line truncates on a phone instead of widening Settings. -->
		<button type="button" class="flex w-0 min-w-0 flex-1 items-center gap-3 rounded-4 text-left" :aria-label="`Open “${s.title}”`" @click="open">
			<span class="flex size-8 shrink-0 items-center justify-center rounded-4 bg-surface-gray-2" aria-hidden="true">
				<span class="lucide-calendar-clock size-4 text-ink-gray-6" />
			</span>
			<div class="min-w-0 flex-1">
				<div class="flex min-w-0 items-center gap-2">
					<p class="truncate text-base-medium text-ink-gray-8">{{ s.title }}</p>
					<Badge :label="badge.label" :theme="badge.theme" variant="subtle" size="sm" class="shrink-0" />
				</div>
				<p class="truncate text-sm text-ink-gray-6" :title="meta">{{ meta }}</p>
				<p v-if="s.pausedReason && !s.enabled" class="truncate text-sm text-ink-amber-6" :title="s.pausedReason">{{ s.pausedReason }}</p>
				<p v-else class="truncate text-sm text-ink-gray-6" :title="runs" data-slot="schedule-runs">{{ runs }}</p>
			</div>
		</button>
		<Button size="sm" variant="ghost" icon="lucide-play" :aria-label="`Run “${s.title}” now`" title="Run now" :loading="running" class="shrink-0" @click="run" />
		<Button v-if="s.enabled" size="sm" label="Pause" :loading="saving" class="shrink-0" @click="setEnabled(false)" />
		<Button v-else-if="resumable" size="sm" label="Resume" :loading="saving" class="shrink-0" @click="setEnabled(true)" />
	</div>
</template>
