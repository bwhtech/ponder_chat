<script setup lang="ts">
import { Alert, Badge, Button, Checkbox, Combobox, FormControl, Select } from "frappe-ui";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { AUTO_MODEL_ID } from "../../shared/auto-model";
import { describeRule, type ScheduleNotify, type ScheduleRule, type ScheduleWeb } from "../../shared/schedules";
import { dialog } from "../dialogs";
import EmptyState from "../EmptyState.vue";
import { defaultModel, loadModels, models } from "../models";
import PanelBody from "../settings/PanelBody.vue";
import PanelHeader from "../settings/PanelHeader.vue";
import { credits as creditsText, count } from "../numbers";
import { openSettings, settings } from "../settings/state";
import { toast } from "../toasts";
import { runNow } from "./run-now";
import { workspaces } from "../workspaces/store";
import {
	browserTimezone,
	createSchedule,
	deleteSchedule,
	loadScheduleRuns,
	savedTimezone,
	schedules,
	timezoneOptions,
	updateSchedule,
	type ScheduleInput,
	type ScheduleRunView,
	type ScheduleView,
} from "./api";
import ScheduleRowsSkeleton from "./ScheduleRowsSkeleton.vue";
import ScheduleRuns from "./ScheduleRuns.vue";
import { badgeOf, nextRunText, tomorrow } from "./state";

/**
 * One schedule, or a new one (`id` "new"): its title, its prompt, when it runs and in which
 * time zone, the model, workspace and web search of its runs, and its emails. Pause, Resume
 * and Delete for one that is saved, with its last 30 days and its runs: a run's chat opens
 * in the page, and Settings closes (SettingsModal.vue).
 */
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ openThread: [id: string] }>();
const isNew = computed(() => props.id === "new");
const schedule = computed(() => (isNew.value ? undefined : schedules.value?.find((each) => each.id === props.id)));
const back = () => (settings.schedule = null);

const FREQUENCIES = [
	{ label: "Once", value: "once" },
	{ label: "Every hour", value: "hourly" },
	{ label: "Every day", value: "daily" },
	{ label: "Every week", value: "weekly" },
	{ label: "Every month", value: "monthly" },
];
const MINUTES = Array.from({ length: 12 }, (_, index) => ({ label: `:${String(index * 5).padStart(2, "0")}`, value: index * 5 }));
const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => ({ label: String(index + 1), value: index + 1 }));
/** Monday first, as people read a week; the values are JavaScript's days (0 is Sunday). */
const WEEK = [
	{ label: "Mon", value: 1 },
	{ label: "Tue", value: 2 },
	{ label: "Wed", value: 3 },
	{ label: "Thu", value: 4 },
	{ label: "Fri", value: 5 },
	{ label: "Sat", value: 6 },
	{ label: "Sun", value: 0 },
];
const WEB_MODES: { label: string; value: ScheduleWeb }[] = [
	{ label: "Off", value: "off" },
	{ label: "Search the web", value: "search" },
];
const NOTIFY: { label: string; value: ScheduleNotify }[] = [
	{ label: "After every run", value: "every_run" },
	{ label: "Only when a run fails or waits for me", value: "failures_only" },
	{ label: "Never", value: "off" },
];
const NO_WORKSPACE = "none";

type Form = Omit<ScheduleInput, "rule" | "workspaceId"> & {
	freq: ScheduleRule["freq"];
	date: string;
	time: string;
	minute: number;
	days: number[];
	monthDay: number;
	workspace: string;
};

const two = (value: number) => String(value).padStart(2, "0");

function formOf(saved: ScheduleView | undefined): Form {
	const rule = saved?.rule ?? { freq: "daily", hour: 9, minute: 0 };
	const [date = tomorrow(), time = "09:00"] = rule.freq === "once" ? rule.runAt.split("T") : [];
	return {
		title: saved?.title ?? "",
		prompt: saved?.prompt ?? "",
		model: saved?.model ?? (defaultModel.value || AUTO_MODEL_ID),
		web: saved?.web ?? "off",
		workspace: saved?.workspaceId ?? NO_WORKSPACE,
		timezone: saved?.timezone ?? savedTimezone.value ?? browserTimezone(),
		notify: saved?.notify ?? "every_run",
		includeReplyEmail: saved?.includeReplyEmail ?? false,
		freq: rule.freq,
		date,
		time: "hour" in rule ? `${two(rule.hour)}:${two(rule.minute)}` : time,
		minute: rule.freq === "hourly" ? rule.minute : 0,
		days: rule.freq === "weekly" ? [...rule.byweekday] : [1],
		monthDay: rule.freq === "monthly" ? rule.bymonthday : 1,
	};
}

const form = reactive<Form>(formOf(schedule.value));
// The schedule arrives after the page when Settings opened on its link: fill the form then.
watch(
	() => schedule.value?.id,
	(id, before) => id && id !== before && Object.assign(form, formOf(schedule.value)),
);
onMounted(() => void (models.value.length || loadModels()));

const rule = computed((): ScheduleRule => {
	const [hour = 9, minute = 0] = form.time.split(":").map(Number);
	switch (form.freq) {
		case "once":
			return { freq: "once", runAt: `${form.date}T${form.time}` };
		case "hourly":
			return { freq: "hourly", minute: form.minute };
		case "daily":
			return { freq: "daily", hour, minute };
		case "weekly":
			return { freq: "weekly", byweekday: [...form.days], hour, minute };
		case "monthly":
			return { freq: "monthly", bymonthday: form.monthDay, hour, minute };
	}
});

const cadence = computed(() => (form.freq === "weekly" && !form.days.length ? "Pick at least one day." : `${describeRule(rule.value)} · ${form.timezone.replaceAll("_", " ")}`));
const zones = computed(() => timezoneOptions(form.timezone, browserTimezone()));
const modelOptions = computed(() => {
	const options = models.value.map((model) => ({ label: model.name, value: model.id }));
	return options.some((option) => option.value === form.model) ? options : [...options, { label: form.model, value: form.model }];
});
const workspaceOptions = computed(() => [{ label: "No workspace", value: NO_WORKSPACE }, ...workspaces.value.map((workspace) => ({ label: workspace.name, value: workspace.id }))]);
const modelNote = computed(() =>
	form.freq === "hourly" ? "Runs every hour use your credits 24 times a day. A lighter model costs less." : "Auto picks a model for each run.",
);

function toggleDay(day: number) {
	form.days = form.days.includes(day) ? form.days.filter((each) => each !== day) : [...form.days, day];
}

const input = (): ScheduleInput => ({
	title: form.title.trim(),
	prompt: form.prompt.trim(),
	model: form.model,
	web: form.web,
	workspaceId: form.workspace === NO_WORKSPACE ? null : form.workspace,
	rule: rule.value,
	timezone: form.timezone,
	notify: form.notify,
	includeReplyEmail: form.notify !== "off" && form.includeReplyEmail,
});

const problem = computed(() => {
	if (!form.title.trim()) return "Give the schedule a title.";
	if (!form.prompt.trim()) return "Write the prompt to run.";
	if (form.freq === "weekly" && !form.days.length) return "Pick at least one day.";
	if (form.freq === "once" && !form.date) return "Pick a date.";
	if (form.freq !== "hourly" && !form.time) return "Pick a time.";
	return "";
});

const saving = ref(false);
async function save() {
	if (problem.value) return void toast.error(problem.value);
	saving.value = true;
	try {
		const saved = isNew.value ? await createSchedule(input()) : await updateSchedule(props.id, input());
		toast.success(saved.nextRunAt ? `Saved. ${nextRunText(saved)}` : "Saved");
		if (isNew.value) settings.schedule = saved.id;
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Not saved.");
	} finally {
		saving.value = false;
	}
}

const pausing = ref(false);
async function setEnabled(enabled: boolean) {
	if (!schedule.value) return;
	pausing.value = true;
	try {
		await updateSchedule(schedule.value.id, { enabled });
		toast.success(enabled ? "Resumed" : "Paused");
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Not saved.");
	} finally {
		pausing.value = false;
	}
}

function remove() {
	const saved = schedule.value;
	if (!saved) return;
	dialog.danger({
		title: `Delete “${saved.title}”?`,
		message: "It will not run again. The chats its runs opened stay in your list.",
		confirmLabel: "Delete",
		onConfirm: async () => {
			await deleteSchedule(saved.id);
			back();
			toast.success(`Deleted “${saved.title}”`);
		},
	});
}

const badge = computed(() => schedule.value && badgeOf(schedule.value));
const reconnect = () => openSettings("connectors");

/** The run history: undefined until its first page loads. */
const runs = ref<ScheduleRunView[] | undefined>();
const nextOffset = ref<number | null>(null);
const runsError = ref("");
const loadingRuns = ref(false);
async function loadRuns(more = false) {
	if (isNew.value) return;
	loadingRuns.value = true;
	runsError.value = "";
	try {
		const page = await loadScheduleRuns(props.id, more ? (nextOffset.value ?? 0) : 0);
		runs.value = more ? [...(runs.value ?? []), ...page.runs] : page.runs;
		nextOffset.value = page.nextOffset;
	} catch (error) {
		runsError.value = error instanceof Error ? error.message : "The runs could not load.";
	} finally {
		loadingRuns.value = false;
	}
}
onMounted(() => void loadRuns());
// A run started here, or one that settled (Settings loads the list again while it goes), shows the runs as they are now.
watch(
	() => schedule.value && `${schedule.value.lastRunAt}|${schedule.value.lastRunStatus}`,
	(now, before) => before !== undefined && now !== before && void loadRuns(),
);

const stats = computed(() => {
	const totals = schedule.value?.stats;
	if (!totals) return [];
	return [
		{ label: "Runs", value: count(totals.runCount) },
		{ label: "Done", value: count(totals.successCount) },
		{ label: "Failed", value: count(totals.failureCount) },
		{ label: "Credits", value: creditsText(totals.totalCredits) },
	];
});

const running = ref(false);
async function run() {
	if (!schedule.value) return;
	running.value = true;
	await runNow(schedule.value);
	running.value = false;
}
</script>

<template>
	<PanelHeader>
		<div class="flex w-full items-center gap-2">
			<Button variant="ghost" icon-left="lucide-arrow-left" label="Schedules" class="-ml-2" @click="back" />
		</div>
	</PanelHeader>
	<PanelBody>
		<div v-if="!isNew && !schedule" class="pt-6">
			<ScheduleRowsSkeleton v-if="!schedules" />
			<EmptyState v-else icon="lucide-calendar-x" title="This schedule was not found" body="It may have been deleted.">
				<Button label="Back to Schedules" @click="back" />
			</EmptyState>
		</div>

		<form v-else class="space-y-6 pb-6 pt-6" @submit.prevent="save">
			<div class="flex flex-wrap items-center gap-x-4 gap-y-3">
				<div class="min-w-0 flex-1 basis-48 space-y-1">
					<div class="flex min-w-0 items-center gap-2">
						<h2 class="truncate text-xl-semibold text-ink-gray-9">{{ schedule?.title ?? "New schedule" }}</h2>
						<Badge v-if="badge" :label="badge.label" :theme="badge.theme" variant="subtle" size="sm" class="shrink-0" />
					</div>
					<p class="text-p-sm text-ink-gray-6">{{ schedule ? nextRunText(schedule) : "Each run opens a new chat with the answer, and uses your daily credits." }}</p>
				</div>
			</div>

			<template v-if="schedule">
				<Alert
					v-if="!schedule.enabled && schedule.pausedReason"
					theme="amber"
					title="Ponder paused this schedule"
					:description="schedule.pausedReason"
					:primary-action="schedule.needsReconnect ? { label: 'Reconnect', onClick: reconnect } : { label: 'Resume', onClick: () => setEnabled(true) }"
					:secondary-action="schedule.needsReconnect ? { label: 'Resume', onClick: () => setEnabled(true) } : undefined"
				/>
				<Alert
					v-else-if="schedule.needsReconnect"
					theme="amber"
					title="A connector needs you to sign in again"
					description="The latest run could not use it. Reconnect it before the next run."
					:primary-action="{ label: 'Reconnect', onClick: reconnect }"
				/>
			</template>

			<section class="space-y-4">
				<FormControl v-model="form.title" label="Title" placeholder="Morning news digest" :maxlength="120" required autocomplete="off" />
				<FormControl
					v-model="form.prompt"
					type="textarea"
					label="Prompt"
					:rows="6"
					:maxlength="8000"
					required
					placeholder="Find the three most important AI news stories of the last day. For each, give a two-line summary and a link."
					description="Write it as a new chat: the run sees nothing from your other chats."
				/>
			</section>

			<section class="space-y-4 border-t border-outline-gray-1 pt-5">
				<h3 class="text-base-semibold text-ink-gray-9">When it runs</h3>
				<div class="grid gap-4 sm:grid-cols-2">
					<Select v-model="form.freq" :options="FREQUENCIES" label="Repeats" />
					<FormControl v-if="form.freq === 'once'" v-model="form.date" type="date" label="Date" />
					<Select v-else-if="form.freq === 'hourly'" v-model="form.minute" :options="MINUTES" label="Minute past the hour" />
					<Select v-else-if="form.freq === 'monthly'" v-model="form.monthDay" :options="MONTH_DAYS" label="Day of the month" />
					<FormControl v-if="form.freq !== 'hourly'" v-model="form.time" type="time" label="Time" />
					<Combobox v-model="form.timezone" :options="zones" label="Time zone" placeholder="Search time zones" open-on-focus />
				</div>
				<div v-if="form.freq === 'weekly'" class="space-y-1.5">
					<p class="text-xs text-ink-gray-5">Days</p>
					<div class="flex flex-wrap gap-1.5" role="group" aria-label="Days of the week">
						<Button
							v-for="day in WEEK"
							:key="day.value"
							:label="day.label"
							:aria-pressed="form.days.includes(day.value)"
							:variant="form.days.includes(day.value) ? 'solid' : 'subtle'"
							theme="gray"
							class="touch-target w-12"
							@click="toggleDay(day.value)"
						/>
					</div>
				</div>
				<p class="flex items-start gap-2 text-p-sm text-ink-gray-6" data-slot="cadence">
					<span class="lucide-calendar-clock mt-0.5 size-4 shrink-0" aria-hidden="true" />
					{{ cadence }}
				</p>
			</section>

			<section class="space-y-4 border-t border-outline-gray-1 pt-5">
				<h3 class="text-base-semibold text-ink-gray-9">How it runs</h3>
				<div class="grid gap-4 sm:grid-cols-2">
					<Select v-model="form.model" :options="modelOptions" label="Model" :description="modelNote" />
					<Select v-model="form.workspace" :options="workspaceOptions" label="Workspace" description="A run in a workspace can read its Sources." />
					<Select v-model="form.web" :options="WEB_MODES" label="Web search" />
				</div>
			</section>

			<section class="space-y-4 border-t border-outline-gray-1 pt-5">
				<h3 class="text-base-semibold text-ink-gray-9">Email</h3>
				<div class="grid gap-4 sm:grid-cols-2">
					<Select v-model="form.notify" :options="NOTIFY" label="Email me" />
				</div>
				<Checkbox
					v-model="form.includeReplyEmail"
					:disabled="form.notify === 'off'"
					label="Put the answer in the email"
					description="Off: the email has the title, the status and a link, and the answer stays in Ponder."
				/>
			</section>

			<div class="flex flex-wrap gap-2 border-t border-outline-gray-1 pt-5">
				<Button type="submit" variant="solid" theme="gray" :label="isNew ? 'Create schedule' : 'Save'" :loading="saving" />
				<template v-if="schedule">
					<Button icon-left="lucide-play" label="Run now" :loading="running" @click="run" />
					<Button v-if="schedule.enabled" icon-left="lucide-pause" label="Pause" :loading="pausing" @click="setEnabled(false)" />
					<Button v-else-if="!(schedule.rule.freq === 'once' && schedule.lastRunAt)" icon-left="lucide-play" label="Resume" :loading="pausing" @click="setEnabled(true)" />
					<Button theme="red" variant="subtle" icon-left="lucide-trash-2" label="Delete" @click="remove" />
				</template>
				<Button v-else label="Cancel" @click="back" />
			</div>
		</form>

		<section v-if="schedule" class="space-y-4 border-t border-outline-gray-1 pb-6 pt-5" data-slot="schedule-performance">
			<div class="space-y-1">
				<h3 class="text-base-semibold text-ink-gray-9">Performance</h3>
				<p class="text-p-sm text-ink-gray-6">Last 30 days</p>
			</div>
			<dl class="grid grid-cols-2 gap-4 sm:grid-cols-4">
				<div v-for="stat in stats" :key="stat.label" class="rounded-4 border border-outline-gray-1 px-3 py-2.5">
					<dt class="text-sm text-ink-gray-6">{{ stat.label }}</dt>
					<dd class="text-lg-semibold text-ink-gray-8">{{ stat.value }}</dd>
				</div>
			</dl>
			<h3 class="pt-2 text-base-semibold text-ink-gray-9">Run history</h3>
			<ScheduleRuns :runs="runs" :error="runsError" :loading="loadingRuns" :more="nextOffset !== null" @retry="loadRuns()" @more="loadRuns(true)" @open-thread="(id) => emit('openThread', id)" />
		</section>
	</PanelBody>
</template>
