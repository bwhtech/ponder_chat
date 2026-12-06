<script setup lang="ts">
import { Button } from "frappe-ui";
import EmptyState from "../EmptyState.vue";
import PanelBody from "../settings/PanelBody.vue";
import PanelHeader from "../settings/PanelHeader.vue";
import { SCHEDULES_INTRO, settings } from "../settings/state";
import { loadSchedules, schedules, schedulesError } from "./api";
import ScheduleRow from "./ScheduleRow.vue";
import ScheduleRowsSkeleton from "./ScheduleRowsSkeleton.vue";

/** Settings, Schedules: the person's schedules, with New schedule. Settings loads the list when it opens (SettingsModal.vue). */
const retry = () => void loadSchedules().catch(() => undefined);
const create = () => (settings.schedule = "new");
</script>

<template>
	<PanelHeader title="Schedules" :description="SCHEDULES_INTRO">
		<template v-if="schedules?.length && !schedulesError" #actions>
			<Button variant="solid" theme="gray" icon-left="lucide-plus" label="New schedule" @click="create" />
		</template>
	</PanelHeader>
	<PanelBody>
		<EmptyState v-if="schedulesError" icon="lucide-circle-alert" title="Your schedules could not load" :body="schedulesError" alert>
			<Button label="Try again" @click="retry" />
		</EmptyState>

		<ScheduleRowsSkeleton v-else-if="!schedules" />

		<template v-else-if="schedules.length">
			<div class="divide-y divide-outline-gray-1">
				<ScheduleRow v-for="schedule in schedules" :key="schedule.id" :schedule="schedule" />
			</div>
			<p class="mt-5 flex items-start gap-2 text-p-sm text-ink-gray-6">
				<span class="lucide-coins mt-0.5 size-4 shrink-0" aria-hidden="true" />
				Each run uses your daily credits. A run that needs a tool Ponder asks about first waits for you.
			</p>
		</template>

		<EmptyState
			v-else
			data-slot="schedules-empty"
			icon="lucide-calendar-clock"
			title="No schedules yet"
			body="Ask Ponder for a daily digest, a weekly summary or a one-time reminder. Each run opens a new chat with the answer."
		>
			<Button variant="solid" theme="gray" icon-left="lucide-plus" label="New schedule" @click="create" />
		</EmptyState>
	</PanelBody>
</template>
