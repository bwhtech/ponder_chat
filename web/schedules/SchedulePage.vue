<script setup lang="ts">
import { Alert, Button, Checkbox, Combobox, Dropdown, FormControl, Select, Skeleton } from "frappe-ui";
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from "vue";
import { AUTO_MODEL_ID } from "../../shared/auto-model";
import { scheduleState, type ScheduleNotify, type ScheduleRule } from "../../shared/schedules";
import { brandName } from "../brand";
import { dialog } from "../dialogs";
import EmptyState from "../EmptyState.vue";
import MarkdownEditorPlaceholder from "../MarkdownEditorPlaceholder.vue";
import { defaultModel, loadModels, models } from "../models";
import { count, credits as creditsText } from "../numbers";
import PanelBody from "../settings/PanelBody.vue";
import PanelHeader from "../settings/PanelHeader.vue";
import { leaveGuard, openSettings, settings } from "../settings/state";
import { toast } from "../toasts";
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
import { runNow } from "./run-now";
import ScheduleRuns from "./ScheduleRuns.vue";
import { fullTime, nextRunText, tomorrow } from "./state";

/**
 * One schedule, or a new one (`id` "new"): its title, its prompt, when it runs, and the
 * model, workspace, web search and emails of its runs. Save is in the header, with Run now,
 * and Pause, Resume and Delete in a menu. Under the form, a saved schedule's runs: a run's
 * chat opens in the page, and Settings closes (SettingsModal.vue).
 */
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ openThread: [id: string] }>();
const isNew = computed(() => props.id === "new");
const schedule = computed(() => (isNew.value ? undefined : schedules.value?.find((each) => each.id === props.id)));

const FREQUENCIES = [
	{ label: "Once", value: "once" },
	{ label: "Every hour", value: "hourly" },
	{ label: "Every day", value: "daily" },
	{ label: "Every week", value: "weekly" },
	{ label: "Every month", value: "monthly" },
];
/** As the list says an hourly rule: "On the hour", "15 past". */
const MINUTES = Array.from({ length: 12 }, (_, index) => ({ label: index ? `${index * 5} past` : "On the hour", value: index * 5 }));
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
const NOTIFY: { label: string; value: ScheduleNotify }[] = [
	{ label: "After every run", value: "every_run" },
	{ label: "When a run needs you", value: "failures_only" },
	{ label: "Never", value: "off" },
];
const NO_WORKSPACE = "none";
/** frappe-ui's padded Checkbox takes clicks on its whole row; here without its padding and hover surface, so it keeps the form's edge. */
const CHECK_ROW = "!h-auto justify-center !bg-transparent !p-0 [@media(pointer:coarse)]:min-h-11";

type Form = Omit<ScheduleInput, "rule" | "workspaceId"> & {
	freq: ScheduleRule["freq"];
	date: string;
	until: string;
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
		until: rule.freq === "once" ? "" : (rule.until ?? ""),
		time: "hour" in rule ? `${two(rule.hour)}:${two(rule.minute)}` : time,
		minute: rule.freq === "hourly" ? rule.minute : 0,
		days: rule.freq === "weekly" ? [...rule.byweekday] : [1],
		monthDay: rule.freq === "monthly" ? rule.bymonthday : 1,
	};
}

function ruleOf(form: Form): ScheduleRule {
	const [hour = 9, minute = 0] = form.time.split(":").map(Number);
	const ends = form.until ? { until: form.until } : {};
	switch (form.freq) {
		case "once":
			return { freq: "once", runAt: `${form.date}T${form.time}` };
		case "hourly":
			return { freq: "hourly", minute: form.minute, ...ends };
		case "daily":
			return { freq: "daily", hour, minute, ...ends };
		case "weekly":
			return { freq: "weekly", byweekday: [...form.days].sort(), hour, minute, ...ends };
		case "monthly":
			return { freq: "monthly", bymonthday: form.monthDay, hour, minute, ...ends };
	}
}

/** What the form saves. */
const inputOf = (form: Form): ScheduleInput => ({
	title: form.title.trim(),
	prompt: form.prompt.trim(),
	model: form.model,
	web: form.web,
	workspaceId: form.workspace === NO_WORKSPACE ? null : form.workspace,
	rule: ruleOf(form),
	timezone: form.timezone,
	notify: form.notify,
	includeReplyEmail: form.notify !== "off" && form.includeReplyEmail,
});

const form = reactive<Form>(formOf(schedule.value));
// The schedule arrives after the page when Settings opened on its link: fill the form then.
watch(
	() => schedule.value?.id,
	(id, before) => id && id !== before && Object.assign(form, formOf(schedule.value)),
);
onMounted(() => void (models.value.length || loadModels()));

/** The form differs from what is saved. A new schedule has nothing saved. */
const dirty = computed(() => isNew.value || JSON.stringify(inputOf(form)) !== JSON.stringify(inputOf(formOf(schedule.value))));

// CodeMirror is large, so it comes with this page, not with Settings. Until it is here, a box of the same size shows the prompt.
const MarkdownEditor = shallowRef<typeof import("../MarkdownEditor.vue").default>();
void import("../MarkdownEditor.vue").then((module) => (MarkdownEditor.value = module.default)).catch(() => undefined);
const PROMPT_PLACEHOLDER = "Find the three most important AI news stories of the last day. For each, give a two-line summary and a link.";

const web = computed({ get: () => form.web === "search", set: (on: boolean) => (form.web = on ? "search" : "off") });
const zones = computed(() => timezoneOptions(form.timezone, browserTimezone()));
const modelOptions = computed(() => {
	const options = [{ label: "Auto", value: AUTO_MODEL_ID }, ...models.value.filter((model) => model.id !== AUTO_MODEL_ID).map((model) => ({ label: model.name, value: model.id }))];
	return options.some((option) => option.value === form.model) ? options : [...options, { label: form.model, value: form.model }];
});
const workspaceOptions = computed(() => [{ label: "None", value: NO_WORKSPACE }, ...workspaces.value.map((workspace) => ({ label: workspace.name, value: workspace.id }))]);

function toggleDay(day: number) {
	form.days = form.days.includes(day) ? form.days.filter((each) => each !== day) : [...form.days, day];
}

/** What stops a save, by the field it is under. Shown once the person has tried to save. */
const problems = computed(() => ({
	title: form.title.trim() ? "" : "Give it a title.",
	prompt: form.prompt.trim() ? "" : "Write the prompt to run.",
	when:
		form.freq === "weekly" && !form.days.length
			? "Pick at least one day."
			: form.freq === "once" && !form.date
				? "Pick a date."
				: form.freq !== "hourly" && !form.time
					? "Pick a time."
					: "",
}));
const tried = ref(false);
const titleField = useTemplateRef<HTMLInputElement>("titleField");
// A new schedule starts at its title.
onMounted(() => isNew.value && titleField.value?.focus());
const shown = computed(() => (tried.value ? problems.value : { title: "", prompt: "", when: "" }));

const saving = ref(false);
async function save() {
	tried.value = true;
	if (problems.value.title) return void titleField.value?.focus();
	if (problems.value.prompt || problems.value.when) return;
	saving.value = true;
	try {
		const saved = isNew.value ? await createSchedule(inputOf(form)) : await updateSchedule(props.id, inputOf(form));
		Object.assign(form, formOf(saved));
		tried.value = false;
		toast.success(isNew.value ? "Schedule created" : "Saved");
		if (isNew.value) {
			leaveGuard.value = null;
			settings.schedule = saved.id;
		}
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Not saved.");
	} finally {
		saving.value = false;
	}
}

/** Edits to a saved schedule, or a new one with words in it. */
const unsaved = computed(() => (isNew.value ? Boolean(form.title.trim() || form.prompt.trim()) : Boolean(schedule.value) && dirty.value));

/** Leaving the page asks first when there are unsaved edits: Back, another tab, a run's chat, or closing Settings. */
function leave(go: () => void) {
	if (!unsaved.value) return go();
	dialog.danger({
		title: "Discard your changes?",
		message: isNew.value ? "This schedule is not saved yet." : `“${schedule.value?.title ?? ""}” keeps what was last saved.`,
		confirmLabel: "Discard",
		onConfirm: go,
	});
}
onMounted(() => (leaveGuard.value = leave));
onBeforeUnmount(() => leaveGuard.value === leave && (leaveGuard.value = null));
const back = () => leave(() => (settings.schedule = null));

const pausing = ref(false);
async function setEnabled(enabled: boolean) {
	if (!schedule.value) return;
	// Resume runs what is saved: edits made to fix a paused schedule are saved first.
	if (enabled && dirty.value) {
		await save();
		if (dirty.value) return;
	}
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
			settings.schedule = null;
			toast.success(`Deleted “${saved.title}”`);
		},
	});
}

const reconnect = () => leave(() => openSettings("connectors"));
const resumeLabel = computed(() => (dirty.value ? "Save and resume" : "Resume"));
/** Why Ponder paused it, without the instruction that the alert's own buttons carry (the email keeps it: server/schedules/report.ts). */
const pauseReason = computed(() => (schedule.value?.pausedReason ?? "").replace(/ (Check the latest run|Reconnect it in Settings, Connectors), then resume it\.$/, ""));
/** Ponder paused it, and says why in an alert that has Resume. */
const pausedByPonder = computed(() => Boolean(schedule.value && !schedule.value.enabled && schedule.value.pausedReason));

/** The line under the title: the next run, or why there is none. */
const status = computed(() => {
	const saved = schedule.value;
	// Ponder paused it: the alert under the title says so, and why.
	if (!saved || pausedByPonder.value) return undefined;
	const state = scheduleState(saved);
	if (state === "needs-approval") return { text: "A run is waiting for you", tone: "text-ink-amber-6", title: undefined };
	if (state === "active") return { text: nextRunText(saved), tone: "text-ink-gray-6", title: saved.nextRunAt ? fullTime(saved.nextRunAt) : undefined };
	if (state === "done") return { text: "Done", tone: "text-ink-gray-6", title: undefined };
	return { text: "Paused", tone: "text-ink-gray-6", title: undefined };
});

/** Pause, or Resume for one that can run again and has no alert offering it; and Delete. */
const menu = computed(() => {
	const saved = schedule.value;
	if (!saved) return [];
	const resumable = !saved.enabled && !pausedByPonder.value && scheduleState(saved) !== "done";
	return [
		...(saved.enabled ? [{ label: "Pause", icon: "lucide-pause", onClick: () => void setEnabled(false) }] : []),
		...(resumable ? [{ label: "Resume", icon: "lucide-play", onClick: () => void setEnabled(true) }] : []),
		{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: remove },
	];
});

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

/** "Last 30 days · 3 done · 1 failed · 36 credits", or nothing before the first run. Skipped runs are in the list, not in a total. */
const totals = computed(() => {
	const stats = schedule.value?.stats;
	if (!stats?.runCount) return "";
	return ["Last 30 days", `${count(stats.successCount)} done`, stats.failureCount ? `${count(stats.failureCount)} failed` : "", `${creditsText(stats.totalCredits)} credits`]
		.filter(Boolean)
		.join(" · ");
});

/** The chat of the newest run, for the alert of a schedule that Ponder paused after its failures. */
const latestChat = computed(() => runs.value?.[0]?.threadId ?? "");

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
			<Button variant="ghost" icon-left="lucide-arrow-left" label="Schedules" class="touch-target -ml-2" @click="back" />
			<!-- On touch the buttons sit further apart, so their 44px areas do not overlap. -->
			<div v-if="isNew || schedule || !schedules" class="ml-auto flex shrink-0 items-center gap-2 [@media(pointer:coarse)]:gap-4">
				<template v-if="!isNew">
					<Button
						icon-left="lucide-play"
						label="Run now"
						:loading="running"
						:disabled="dirty || !schedule"
						:title="dirty ? 'Save your changes first' : undefined"
						class="touch-target"
						@click="run"
					/>
					<Dropdown v-if="schedule" :options="menu" align="end">
						<Button icon="lucide-ellipsis" aria-label="More actions" :loading="pausing" class="touch-target" />
					</Dropdown>
					<Button v-else icon="lucide-ellipsis" aria-label="More actions" disabled />
				</template>
				<Button variant="solid" theme="gray" :label="isNew ? 'Create' : 'Save'" :loading="saving" :disabled="!dirty" class="touch-target" @click="save" />
			</div>
		</div>
	</PanelHeader>
	<PanelBody>
		<div v-if="!isNew && !schedule" class="pt-5">
			<!-- The page's own shape while the schedule loads: its labels and headings as text, bars where the values go. -->
			<div v-if="!schedules" class="space-y-8" aria-busy="true" aria-label="Loading the schedule">
				<div class="space-y-4">
					<div>
						<div class="flex h-[calc(1lh+0.5rem+1px)] items-center text-xl-semibold [@media(pointer:coarse)]:min-h-11"><Skeleton class="h-5 w-56 max-w-full rounded-4" /></div>
						<div class="mt-1 flex h-[1lh] items-center text-p-sm"><Skeleton class="h-3 w-32 rounded-4" /></div>
					</div>
					<div class="space-y-1.5">
						<p class="text-sm leading-tighter text-ink-gray-6">Prompt</p>
						<Skeleton class="h-28 w-full rounded-4" />
						<p class="text-p-sm text-ink-gray-5">Each run starts fresh, without your other chats.</p>
					</div>
				</div>
				<section
					v-for="group in [
						['Schedule', 'Repeats', 'Time', 'Time zone'],
						['Options', 'Model', 'Workspace', 'Email me'],
					]"
					:key="group[0]"
					class="space-y-3"
				>
					<h3 class="text-base-semibold text-ink-gray-9">{{ group[0] }}</h3>
					<div class="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(3,minmax(0,1fr))]">
						<div v-for="label in group.slice(1)" :key="label" class="space-y-1.5">
							<p class="text-sm leading-tighter text-ink-gray-6">{{ label }}</p>
							<Skeleton class="h-7 w-full rounded-4" />
						</div>
					</div>
					<div v-if="group[0] === 'Options'" class="space-y-3 pt-1 [@media(pointer:coarse)]:space-y-0">
						<Checkbox disabled padded label="Search the web" :class="CHECK_ROW" />
						<Checkbox disabled padded label="Include the answer in the email" :class="CHECK_ROW" />
					</div>
				</section>
				<section class="space-y-3">
					<h3 class="text-base-semibold text-ink-gray-9">Runs</h3>
					<Skeleton class="h-3 w-48 rounded-4" />
				</section>
			</div>
			<EmptyState v-else icon="lucide-calendar-x" title="This schedule was not found" body="It may have been deleted.">
				<Button label="Back to Schedules" class="touch-target" @click="settings.schedule = null" />
			</EmptyState>
		</div>

		<div v-else class="space-y-8 pb-6 pt-5">
			<form class="schedule-form space-y-8" @submit.prevent="save">
				<div class="space-y-4">
					<div>
						<!-- The title is the page's heading and its own field: no box, a rule under it on hover, focus and error, on the form's own edges. -->
						<input
							v-model="form.title"
							aria-label="Title"
							placeholder="Untitled schedule"
							maxlength="120"
							autocomplete="off"
							ref="titleField"
							data-slot="schedule-title"
							:aria-invalid="Boolean(shown.title)"
							:class="shown.title ? 'title-invalid' : 'border-transparent hover:border-outline-gray-2 focus:border-outline-gray-4'"
							class="block w-full truncate rounded-none border-0 border-b bg-transparent px-0 py-1 text-xl-semibold text-ink-gray-9 transition-colors duration-150 ease-out-strong focus:outline-none focus:ring-0 [@media(pointer:coarse)]:min-h-11 motion-reduce:transition-none"
						/>
						<p v-if="shown.title" class="mt-1 text-p-sm text-ink-red-6" role="alert">{{ shown.title }}</p>
						<p v-else-if="status?.text" class="mt-1 text-p-sm" :class="status.tone" :title="status.title" data-slot="schedule-status">{{ status.text }}</p>
					</div>

					<template v-if="schedule">
						<Alert
							v-if="pausedByPonder"
							theme="amber"
							:title="`${brandName} paused this schedule`"
							:description="pauseReason"
							:primary-action="schedule.needsReconnect ? { label: 'Reconnect', onClick: reconnect } : { label: resumeLabel, onClick: () => setEnabled(true) }"
							:secondary-action="
								schedule.needsReconnect
									? { label: resumeLabel, onClick: () => setEnabled(true) }
									: latestChat
										? { label: 'Open the latest run', onClick: () => emit('openThread', latestChat) }
										: undefined
							"
						/>
						<Alert
							v-else-if="schedule.needsReconnect"
							theme="amber"
							title="A connector needs you to sign in again"
							description="The latest run could not use it."
							:primary-action="{ label: 'Reconnect', onClick: reconnect }"
						/>
					</template>

					<div class="space-y-1.5">
						<p class="text-sm leading-tighter text-ink-gray-6">Prompt</p>
						<div class="min-h-28">
							<component :is="MarkdownEditor" v-if="MarkdownEditor" v-model="form.prompt" plain :invalid="Boolean(shown.prompt)" label="Prompt" :placeholder="PROMPT_PLACEHOLDER" />
							<MarkdownEditorPlaceholder v-else plain :text="form.prompt" :placeholder="PROMPT_PLACEHOLDER" />
						</div>
						<p v-if="shown.prompt" class="text-p-sm text-ink-red-6" role="alert">{{ shown.prompt }}</p>
						<p v-else class="text-p-sm text-ink-gray-5">Each run starts fresh, without your other chats.</p>
					</div>
				</div>

				<section class="space-y-3" aria-labelledby="schedule-when">
					<h3 id="schedule-when" class="text-base-semibold text-ink-gray-9">Schedule</h3>
					<div class="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(3,minmax(0,1fr))]">
						<Select v-model="form.freq" :options="FREQUENCIES" label="Repeats" />
						<FormControl v-if="form.freq === 'once'" v-model="form.date" type="date" label="Date" format="D MMM YYYY" />
						<Select v-else-if="form.freq === 'hourly'" v-model="form.minute" :options="MINUTES" label="Minute" />
						<Select v-else-if="form.freq === 'monthly'" v-model="form.monthDay" :options="MONTH_DAYS" label="Day of the month" />
						<FormControl v-if="form.freq !== 'hourly'" v-model="form.time" type="time" label="Time" format="h:mm A" />
						<Combobox v-model="form.timezone" :options="zones" label="Time zone" placeholder="Search time zones" open-on-focus />
						<FormControl v-if="form.freq !== 'once'" v-model="form.until" type="date" label="Last day" placeholder="Never" format="D MMM YYYY" />
					</div>
					<div v-if="form.freq === 'weekly'" class="space-y-1.5">
						<p class="text-sm leading-tighter text-ink-gray-6">Days</p>
						<!-- One row on every screen: the days share a phone's width, and on touch they are 44px tall. -->
						<div class="flex gap-1.5" role="group" aria-label="Days of the week">
							<Button
								v-for="day in WEEK"
								:key="day.value"
								:label="day.label"
								:aria-pressed="form.days.includes(day.value)"
								:variant="form.days.includes(day.value) ? 'solid' : 'subtle'"
								theme="gray"
								class="min-w-0 flex-1 sm:w-12 sm:flex-none [@media(pointer:coarse)]:h-11"
								@click="toggleDay(day.value)"
							/>
						</div>
					</div>
					<p v-if="shown.when" class="text-p-sm text-ink-red-6" role="alert">{{ shown.when }}</p>
				</section>

				<section class="space-y-3" aria-labelledby="schedule-options">
					<h3 id="schedule-options" class="text-base-semibold text-ink-gray-9">Options</h3>
					<div class="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(3,minmax(0,1fr))]">
						<Select v-model="form.model" :options="modelOptions" label="Model" />
						<Select v-model="form.workspace" :options="workspaceOptions" label="Workspace" />
						<Select v-model="form.notify" :options="NOTIFY" label="Email me" />
					</div>
					<!-- Each is its own row, and on touch the whole 44px row ticks it. -->
					<div class="space-y-3 pt-1 [@media(pointer:coarse)]:space-y-0">
						<Checkbox v-model="web" padded label="Search the web" :class="CHECK_ROW" />
						<Checkbox v-if="form.notify !== 'off'" v-model="form.includeReplyEmail" padded label="Include the answer in the email" :class="CHECK_ROW" />
					</div>
				</section>
				<!-- Enter in a field saves, as the header's button does. -->
				<button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
			</form>

			<section v-if="schedule" class="space-y-3" data-slot="schedule-performance" aria-labelledby="schedule-runs-heading">
				<div class="space-y-1">
					<h3 id="schedule-runs-heading" class="text-base-semibold text-ink-gray-9">Runs</h3>
					<p v-if="totals" class="text-p-sm text-ink-gray-6" data-slot="schedule-totals">{{ totals }}</p>
				</div>
				<ScheduleRuns
					:runs="runs"
					:error="runsError"
					:loading="loadingRuns"
					:more="nextOffset !== null"
					@retry="loadRuns()"
					@more="loadRuns(true)"
					@open-thread="(id) => emit('openThread', id)"
				/>
			</section>
		</div>
	</PanelBody>
</template>

<style scoped>
/* frappe-ui's time, date and zone pickers draw a darker chevron than its Select. One row holds both, so they share Select's. */
.schedule-form :deep([data-slot="chevron"]),
.schedule-form :deep([data-slot="chevron"] > span) {
	color: var(--ink-gray-4);
}
/* The alert's buttons (Resume, Reconnect, Open the latest run) get the 44px touch area that
   .touch-target gives, and stand far enough apart that two areas do not overlap. */
@media (pointer: coarse) {
	.schedule-form :deep([data-slot="actions"]) {
		gap: 1rem;
	}
	.schedule-form :deep([data-slot="actions"] button) {
		position: relative;
	}
	.schedule-form :deep([data-slot="actions"] button::after) {
		content: "";
		position: absolute;
		top: 50%;
		left: 50%;
		width: max(100% + 16px, 44px);
		height: max(100% + 16px, 44px);
		transform: translate(-50%, -50%);
	}
}
/* The empty title's rule after a failed save: red, also while it has the focus (the form plugin sets its own border colour on focus). */
.title-invalid,
.title-invalid:focus {
	border-color: var(--ink-red-6);
}
</style>
