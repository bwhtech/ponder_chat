<script setup lang="ts">
import { Button } from "frappe-ui";
import { brandName } from "../brand";
import EmptyState from "../EmptyState.vue";
import PanelBody from "../settings/PanelBody.vue";
import PanelHeader from "../settings/PanelHeader.vue";
import { SCHEDULES_INTRO, settings } from "../settings/state";
import { loadSchedules, schedules, schedulesError } from "./api";
import ScheduleRow from "./ScheduleRow.vue";
import ScheduleRowsSkeleton from "./ScheduleRowsSkeleton.vue";
import { inListOrder } from "./state";

/** Settings, Schedules: the person's schedules, with New schedule. Settings loads the list when it opens (SettingsModal.vue). */
const retry = () => void loadSchedules().catch(() => undefined);
const create = () => (settings.schedule = "new");
</script>

<template>
	<PanelHeader title="Schedules" :description="SCHEDULES_INTRO">
		<template v-if="schedules?.length && !schedulesError" #actions>
			<Button variant="solid" theme="gray" icon-left="lucide-plus" label="New schedule" class="touch-target" @click="create" />
		</template>
	</PanelHeader>
	<PanelBody>
		<EmptyState v-if="schedulesError" icon="lucide-circle-alert" title="Your schedules could not load" :body="schedulesError" alert>
			<Button label="Try again" class="touch-target" @click="retry" />
		</EmptyState>

		<ScheduleRowsSkeleton v-else-if="!schedules" class="pt-2" />

		<div v-else-if="schedules.length" class="divide-y divide-outline-gray-1 pt-2">
			<div v-for="schedule in inListOrder(schedules)" :key="schedule.id"><ScheduleRow :schedule="schedule" /></div>
		</div>

		<EmptyState
			v-else
			data-slot="schedules-empty"
			icon="lucide-calendar-clock"
			title="No schedules yet"
			:body="`Ask ${brandName} in a chat, or make one here. Each run opens a new chat.`"
		>
			<Button variant="solid" theme="gray" icon-left="lucide-plus" label="New schedule" class="touch-target" @click="create" />
		</EmptyState>
	</PanelBody>
</template>
