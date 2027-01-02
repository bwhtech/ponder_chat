<script setup lang="ts">
import { Button, PageHeader, PageHeaderMobile, Skeleton, Switch, toast } from "frappe-ui";
import { computed, inject, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { brandName } from "../../brand";
import EmptyState from "../../EmptyState.vue";
import { admin, unwrap, type AdminTool } from "../api";
import AccountMenu from "../components/AccountMenu.vue";
import ToolFields from "../components/ToolFields.vue";
import { SETTINGS_TAB_KEY } from "../lib/settings-guard";
import { SWITCH_TOUCH } from "../lib/touch";
import { isMobile } from "../lib/viewport";
import { settingsOpen, settingsTab } from "../store";

/**
 * Tools (server/tools/ToolRegistry.ts): built-in capabilities grouped by category in the
 * server's order. Each switch saves at once for everyone. Send email also appears in
 * Settings -> Email, and Schedules also appears in Settings -> General.
 */
const router = useRouter();
const tools = shallowRef<readonly AdminTool[]>([]);
const status = ref<{ kind: "loading" } | { kind: "loaded" } | { kind: "error"; message: string }>({ kind: "loading" });
/** Pending optimistic change by tool name. */
const saving = reactive(new Map<string, Change>());
/** Names whose save has been in flight long enough to show a calm "Saving…" hint. */
const slowSaving = reactive(new Set<string>());
const slowShownAt = new Map<string, number>();
const slowTimers = new Map<string, ReturnType<typeof setTimeout>>();
const scrollTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Inline failure hint when a row's switch toggle or reset did not go through. */
const toggleErrors = reactive(new Map<string, string>());
/** Inline failure hint when a tool's settings panel save did not go through. */
const configErrors = reactive(new Map<string, string>());
/** Tools whose settings panel is currently open. */
const openFields = reactive(new Set<string>());
/** Tools whose settings panel has unsaved edits. */
const dirtyFields = reactive(new Set<string>());
/** Whether technical details are expanded on the fatal load error state. */
const showErrorDetails = ref(false);

const CATEGORIES: Record<AdminTool["category"], string> = {
	web: "Web",
	documents: "Documents",
	automation: "Automation",
	communication: "Communication",
	compute: "Compute",
	workspace: "Workspaces",
	interaction: "Interaction",
};

const TOOL_ICONS: Record<string, string> = {
	web_search: "lucide-search",
	web_fetch: "lucide-globe",
	offer_web_search: "lucide-compass",
	write_artifact: "lucide-file-text",
	create_schedule: "lucide-calendar-plus",
	list_schedules: "lucide-list-todo",
	send_email: "lucide-mail",
};

const SKELETON_GROUPS = [
	{
		labelWidth: "w-10",
		footnote: false,
		rows: [
			{ title: "w-24", body: "max-w-sm", mobileTwoLines: true },
			{ title: "w-32", body: "max-w-md", mobileTwoLines: true },
			{ title: "w-36", body: "max-w-md", mobileTwoLines: true },
		],
	},
	{ labelWidth: "w-20", footnote: false, rows: [{ title: "w-20", body: "max-w-md", mobileTwoLines: true }] },
	{
		labelWidth: "w-20",
		footnote: true,
		rows: [
			{ title: "w-32", body: "max-w-sm", mobileTwoLines: true },
			{ title: "w-28", body: "max-w-xs", mobileTwoLines: false },
		],
	},
	{ labelWidth: "w-24", footnote: false, rows: [{ title: "w-24", body: "max-w-md", mobileTwoLines: true }] },
] as const;

let asked = 0;
async function load() {
	const mine = ++asked;
	try {
		const data = await unwrap(admin.tools.$get());
		if (mine !== asked) return;
		tools.value = data.tools;
		status.value = { kind: "loaded" };
	} catch (e) {
		if (mine !== asked) return;
		if (status.value.kind === "loaded") toast.error((e as Error).message);
		else {
			showErrorDetails.value = false;
			status.value = { kind: "error", message: (e as Error).message };
		}
	}
}
function retry() {
	status.value = { kind: "loading" };
	void load();
}
void load();

// The settings dialog opens over this page, and can change a switch here or set up what a tool needs.
watch(settingsOpen, (open) => !open && void load());

onBeforeUnmount(() => {
	for (const timer of slowTimers.values()) clearTimeout(timer);
	slowTimers.clear();
	for (const timer of scrollTimers.values()) clearTimeout(timer);
	scrollTimers.clear();
});

type Change = { enabled: boolean } | { config: Record<string, unknown> };

const SLOW_SHOW_MS = 350;
const SLOW_HOLD_MS = 300;

function clearSlowHint(name: string) {
	const pending = slowTimers.get(name);
	if (pending) {
		clearTimeout(pending);
		slowTimers.delete(name);
	}
	const shownAt = slowShownAt.get(name);
	if (shownAt === undefined) return;
	slowShownAt.delete(name);
	const remaining = SLOW_HOLD_MS - (Date.now() - shownAt);
	if (remaining <= 0) slowSaving.delete(name);
	else {
		const hold = setTimeout(() => {
			slowSaving.delete(name);
			slowTimers.delete(name);
		}, remaining);
		slowTimers.set(name, hold);
	}
}

async function save(tool: AdminTool, change: Change, done: string, source: "row" | "fields" = "row") {
	if (saving.has(tool.name)) return;
	if (source === "fields") configErrors.delete(tool.name);
	else toggleErrors.delete(tool.name);
	saving.set(tool.name, change);
	const existing = slowTimers.get(tool.name);
	if (existing) clearTimeout(existing);
	const timer = setTimeout(() => {
		slowSaving.add(tool.name);
		slowShownAt.set(tool.name, Date.now());
		slowTimers.delete(tool.name);
	}, SLOW_SHOW_MS);
	slowTimers.set(tool.name, timer);
	// A list asked for before this change must not put the old values back.
	asked++;
	try {
		const next = await unwrap(admin.tools[":name"].$put({ param: { name: tool.name }, json: change }));
		tools.value = tools.value.map((each) => (each.name === next.name ? next : each));
		toast.success(done);
	} catch {
		if (source === "fields") configErrors.set(tool.name, "Could not save settings. Try again.");
		else toggleErrors.set(tool.name, "Could not save. Try again.");
	} finally {
		clearSlowHint(tool.name);
		saving.delete(tool.name);
		void load();
	}
}

const setEnabled = (tool: AdminTool, enabled: boolean) => save(tool, { enabled }, enabled ? `${tool.label} is on` : `${tool.label} is off`, "row");

/** The new value while it saves, and the saved one again if that fails. */
function isOn(tool: AdminTool) {
	const change = saving.get(tool.name);
	return change && "enabled" in change ? change.enabled : tool.enabled;
}

function isSavingConfig(tool: AdminTool) {
	const change = saving.get(tool.name);
	return Boolean(change && "config" in change);
}

const toolsByName = computed(() => new Map(tools.value.map((tool) => [tool.name, tool])));

/** Precomputed pause reasons for tools whose required admin dependency is currently unavailable. */
const pauseReasonByName = computed(() => {
	const reasons = new Map<string, string>();
	for (const tool of tools.value) {
		if (!isOn(tool) || !tool.requires?.length) continue;
		for (const reqName of tool.requires) {
			const req = toolsByName.value.get(reqName);
			if (!req) continue;
			if (!isOn(req)) {
				reasons.set(tool.name, `Paused while the ${req.label} tool is off.`);
				break;
			}
			if (!req.configValid) {
				reasons.set(tool.name, `Paused until the ${req.label} tool settings are reset.`);
				break;
			}
			if (!req.prerequisite.met) {
				reasons.set(tool.name, `Paused until the ${req.label} tool is set up.`);
				break;
			}
		}
	}
	return reasons;
});

/** Tools grouped by category in server order. */
const groups = computed(() => {
	const order: AdminTool["category"][] = [];
	const byCategory = new Map<AdminTool["category"], AdminTool[]>();
	for (const tool of tools.value) {
		let bucket = byCategory.get(tool.category);
		if (!bucket) {
			bucket = [];
			byCategory.set(tool.category, bucket);
			order.push(tool.category);
		}
		bucket.push(tool);
	}
	return order.map((category) => ({ category, label: CATEGORIES[category], tools: byCategory.get(category)! }));
});

const bothSchedulesOff = computed(() => {
	const create = toolsByName.value.get("create_schedule");
	const list = toolsByName.value.get("list_schedules");
	return Boolean(create && list && !isOn(create) && !isOn(list));
});

function iconOf(tool: AdminTool) {
	return TOOL_ICONS[tool.name] ?? "lucide-wrench";
}

function isEffective(tool: AdminTool) {
	return isOn(tool) && !pauseReasonByName.value.has(tool.name);
}

function iconTone(tool: AdminTool) {
	if (!tool.configValid && isOn(tool)) return "bg-surface-red-2 text-ink-red-7";
	if (!tool.prerequisite.met && isOn(tool)) return "bg-surface-amber-2 text-ink-amber-7";
	if (!isEffective(tool)) return "bg-surface-gray-2 text-ink-gray-4";
	return "bg-surface-gray-2 text-ink-gray-7";
}

function scheduleScrollIntoView(name: string, target: "open" | "actions") {
	const existing = scrollTimers.get(name);
	if (existing) {
		clearTimeout(existing);
		scrollTimers.delete(name);
	}
	const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
	const scrollIntoPlace = () => {
		const el =
			target === "actions"
				? document.querySelector<HTMLElement>(`[data-tool="${name}"] [data-slot="config-actions"]`)
				: document.querySelector<HTMLElement>(`[data-tool="${name}"]`);
		if (!el || typeof el.scrollIntoView !== "function") return;
		const block = target === "open" && typeof window !== "undefined" && el.getBoundingClientRect().height > window.innerHeight - 120 ? "start" : "nearest";
		el.scrollIntoView({ block, behavior: reduced ? "auto" : "smooth" });
	};
	if (reduced) {
		void nextTick(scrollIntoPlace);
		return;
	}
	const timer = setTimeout(() => {
		scrollTimers.delete(name);
		scrollIntoPlace();
	}, 210);
	scrollTimers.set(name, timer);
}

function toggleFields(name: string) {
	if (openFields.has(name)) {
		const existing = scrollTimers.get(name);
		if (existing) {
			clearTimeout(existing);
			scrollTimers.delete(name);
		}
		openFields.delete(name);
		return;
	}
	openFields.add(name);
	scheduleScrollIntoView(name, "open");
}

function setDirty(name: string, dirty: boolean) {
	const wasDirty = dirtyFields.has(name);
	if (dirty) {
		dirtyFields.add(name);
		if (!wasDirty && openFields.has(name)) scheduleScrollIntoView(name, "actions");
	} else {
		dirtyFields.delete(name);
		configErrors.delete(name);
	}
}

function lowerFirst(sentence: string) {
	return sentence ? sentence[0]!.toLowerCase() + sentence.slice(1) : sentence;
}

const switchSettingsTab = inject(SETTINGS_TAB_KEY, null);

/** The settings dialog on that tab. Phones have the Settings page instead (router.ts). */
function openSettings(tab: string) {
	if (switchSettingsTab) return switchSettingsTab(tab);
	if (isMobile.value) return void router.push({ path: "/settings", hash: `#${tab}` });
	settingsTab.value = tab;
	settingsOpen.value = true;
}

const noteId = (tool: AdminTool) => `tool-note-${tool.name}`;
const pauseId = (tool: AdminTool) => `tool-pause-${tool.name}`;
const alertId = (tool: AdminTool) => `tool-alert-${tool.name}`;
const fieldsId = (tool: AdminTool) => `tool-fields-${tool.name}`;

function describedBy(tool: AdminTool) {
	const ids = [noteId(tool)];
	if (pauseReasonByName.value.has(tool.name)) ids.push(pauseId(tool));
	if (!tool.configValid || !tool.prerequisite.met) ids.push(alertId(tool));
	return ids.join(" ");
}
</script>

<template>
	<PageHeaderMobile v-if="isMobile" title="Tools">
		<template #prefix><AccountMenu compact /></template>
	</PageHeaderMobile>
	<PageHeader v-else>
		<div class="mx-auto flex w-full max-w-[61.5rem] items-center gap-2">
			<h1 class="text-lg-semibold text-ink-gray-9">Tools</h1>
		</div>
	</PageHeader>

	<div class="mx-auto w-full max-w-5xl px-3 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] pt-3 sm:px-5 md:pb-12 md:pt-4">
		<EmptyState v-if="status.kind === 'error'" icon="lucide-circle-alert" title="Could not load tools" body="Something went wrong. Try again." alert>
			<div class="flex flex-col items-center gap-3">
				<Button label="Try again" class="touch-target select-none transition-transform duration-100 active:scale-[0.97] motion-reduce:transform-none" @click="retry" />
				<div v-if="status.message" class="flex max-w-sm flex-col items-center text-center">
					<button
						type="button"
						class="touch-target inline-flex items-center gap-1 rounded-4 px-2 py-1 text-p-xs text-ink-gray-6 select-none transition-colors duration-150 can-hover:hover:text-ink-gray-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
						:aria-expanded="showErrorDetails"
						aria-controls="tools-error-details"
						@click="showErrorDetails = !showErrorDetails"
					>
						<span
							class="lucide-chevron-right size-3.5 transition-transform duration-200 ease-out-strong motion-reduce:transition-none"
							:class="showErrorDetails ? 'rotate-90' : ''"
							aria-hidden="true"
						/>
						<span>Technical details</span>
					</button>
					<div
						id="tools-error-details"
						:inert="!showErrorDetails"
						class="grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong motion-reduce:transition-none"
						:class="showErrorDetails ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
					>
						<div class="overflow-hidden">
							<p class="pt-1 font-mono text-p-xs text-ink-gray-6">{{ status.message }}</p>
						</div>
					</div>
				</div>
			</div>
		</EmptyState>

		<div v-else class="max-w-[48rem]">
			<p class="max-w-[68ch] pb-4 text-p-sm text-ink-gray-6">Choose which built-in tools {{ brandName }} can use in replies. Changes apply to everyone.</p>

			<div v-if="status.kind === 'loading'" class="space-y-5" aria-busy="true" aria-label="Loading tools">
				<div v-for="(group, gIdx) in SKELETON_GROUPS" :key="gIdx" class="space-y-1.5">
					<div class="flex h-[1lh] items-center text-sm-medium"><Skeleton class="h-3.5 rounded-4" :class="group.labelWidth" /></div>
					<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 bg-surface-white">
						<div v-for="(row, rIdx) in group.rows" :key="rIdx" class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 sm:items-start">
							<Skeleton class="col-start-1 row-start-1 size-8 rounded-6 sm:row-span-2 sm:mt-0.5" />
							<div class="col-start-2 row-start-1 flex h-5 min-w-0 items-center sm:self-start">
								<Skeleton class="h-3.5 rounded-4" :class="row.title" />
							</div>
							<div class="col-start-3 row-start-1 flex shrink-0 items-center sm:row-span-2 sm:self-center">
								<Skeleton class="h-5 w-8 rounded-full" />
							</div>
							<div class="col-span-full row-start-2 mt-1 space-y-1.5 text-p-sm sm:col-start-2 sm:col-span-1 sm:mt-0 sm:space-y-0">
								<div class="flex h-[1lh] items-center"><Skeleton class="h-3 w-full rounded-4" :class="row.body" /></div>
								<div v-if="row.mobileTwoLines" class="flex h-[1lh] items-center sm:hidden"><Skeleton class="h-3 w-2/3 rounded-4" /></div>
							</div>
						</div>
					</div>
					<div v-if="group.footnote" class="flex h-[1lh] items-center pt-0.5 text-p-xs"><Skeleton class="h-3 w-64 rounded-4" /></div>
				</div>
			</div>

			<EmptyState v-else-if="!tools.length" icon="lucide-wrench" title="No tools" body="This server has no built-in tools." />

			<div v-else class="space-y-5">
				<section v-for="group in groups" :key="group.category" :aria-labelledby="`tools-group-${group.category}`" class="space-y-1.5">
					<h2 :id="`tools-group-${group.category}`" class="text-sm-medium text-ink-gray-6">{{ group.label }}</h2>
					<ul class="divide-y divide-outline-gray-1 overflow-hidden rounded-6 border border-outline-gray-2 bg-surface-white">
						<li
							v-for="tool in group.tools"
							:key="tool.name"
							:data-tool="tool.name"
							class="scroll-mt-16 scroll-mb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] px-4 py-3 sm:scroll-mb-8"
						>
							<div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:items-start">
								<span
									class="col-start-1 row-start-1 flex size-8 shrink-0 items-center justify-center rounded-6 transition-colors duration-150 ease-out-strong sm:row-span-2 sm:mt-0.5 motion-reduce:transition-none"
									:class="iconTone(tool)"
									aria-hidden="true"
								>
									<span class="size-4" :class="iconOf(tool)" />
								</span>

								<h3
									class="col-start-2 row-start-1 min-w-0 self-center text-base-medium leading-5 transition-colors duration-150 ease-out-strong sm:self-start motion-reduce:transition-none"
									:class="isEffective(tool) ? 'text-ink-gray-9' : 'text-ink-gray-7'"
								>
									{{ tool.label }}
								</h3>

								<div class="relative col-start-3 row-start-1 flex shrink-0 items-center gap-2 sm:row-span-2 sm:self-center">
									<span
										class="sr-only sm:not-sr-only sm:pointer-events-none sm:absolute sm:right-full sm:mr-2 sm:whitespace-nowrap sm:text-p-xs sm:text-ink-gray-6"
										role="status"
										aria-live="polite"
									>
										{{ slowSaving.has(tool.name) ? "Saving…" : "" }}
									</span>
									<Button
										v-if="tool.fields.length"
										variant="ghost"
										size="sm"
										:aria-expanded="openFields.has(tool.name)"
										:aria-controls="fieldsId(tool)"
										:aria-label="!openFields.has(tool.name) && dirtyFields.has(tool.name) ? `${tool.label} settings, unsaved changes` : `${tool.label} settings`"
										class="touch-target select-none transition-transform duration-100 active:scale-[0.97] motion-reduce:transform-none"
										@click="toggleFields(tool.name)"
									>
										<span class="flex items-center gap-1.5 text-ink-gray-7">
											<span
												v-if="!openFields.has(tool.name) && dirtyFields.has(tool.name)"
												class="size-1.5 rounded-full bg-surface-amber-7"
												data-slot="unsaved-dot"
												aria-hidden="true"
											/>
											<span>Settings</span>
											<span
												class="lucide-chevron-down size-3.5 transition-transform duration-200 ease-out-strong motion-reduce:transition-none"
												:class="openFields.has(tool.name) ? 'rotate-180' : ''"
												aria-hidden="true"
											/>
										</span>
									</Button>
									<Switch
										:model-value="isOn(tool)"
										:aria-label="`${tool.label} on for everyone`"
										:aria-describedby="describedBy(tool)"
										:aria-busy="saving.has(tool.name) || undefined"
										:class="[SWITCH_TOUCH, saving.has(tool.name) ? 'pointer-events-none' : '']"
										@update:model-value="(on: boolean) => setEnabled(tool, on)"
									/>
								</div>

								<p :id="noteId(tool)" class="col-span-full row-start-2 mt-1 max-w-[68ch] text-pretty text-p-sm text-ink-gray-6 sm:col-start-2 sm:col-span-1 sm:mt-0">
									{{ tool.summary }}
								</p>

								<p
									v-if="pauseReasonByName.has(tool.name)"
									:id="pauseId(tool)"
									class="col-span-full mt-1 flex items-start gap-1.5 text-p-xs text-ink-gray-6 sm:col-span-2 sm:col-start-2"
									data-slot="tool-paused"
								>
									<span class="lucide-circle-pause mt-0.5 size-3.5 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<span>{{ pauseReasonByName.get(tool.name) }}</span>
								</p>

								<p
									class="col-span-full text-p-xs text-ink-red-6 sm:col-span-2 sm:col-start-2"
									:class="toggleErrors.has(tool.name) ? 'mt-1' : 'sr-only'"
									role="status"
									aria-live="polite"
									data-slot="row-save-error"
								>
									{{ toggleErrors.get(tool.name) ?? "" }}
								</p>

								<div
									v-if="!tool.configValid"
									:id="alertId(tool)"
									class="col-span-full mt-2 flex flex-col gap-2 rounded-6 border border-outline-red-2 bg-surface-red-2/50 px-3 py-2 dark:bg-surface-red-2/35 sm:col-span-2 sm:col-start-2 sm:flex-row sm:items-center sm:justify-between"
									data-slot="tool-invalid"
								>
									<div class="flex items-start gap-2">
										<span class="lucide-circle-alert mt-0.5 size-4 shrink-0 text-ink-red-7" aria-hidden="true" />
										<p class="text-p-sm text-ink-gray-8">Not active in replies — saved settings are not valid.</p>
									</div>
									<Button
										size="sm"
										variant="subtle"
										theme="red"
										class="touch-target w-full shrink-0 select-none transition-transform duration-100 active:scale-[0.97] sm:w-auto motion-reduce:transform-none"
										label="Reset settings"
										:disabled="saving.has(tool.name)"
										@click="save(tool, { config: {} }, `${tool.label} has its default settings`, 'row')"
									/>
								</div>

								<div
									v-else-if="!tool.prerequisite.met"
									:id="alertId(tool)"
									class="col-span-full mt-2 flex flex-col gap-2 rounded-6 border border-outline-amber-3 bg-surface-amber-2/60 px-3 py-2 sm:col-span-2 sm:col-start-2 sm:flex-row sm:items-center sm:justify-between"
									data-slot="tool-prerequisite"
								>
									<div class="flex items-start gap-2">
										<span class="lucide-triangle-alert mt-0.5 size-4 shrink-0 text-ink-amber-7" aria-hidden="true" />
										<p class="text-p-sm text-ink-gray-8">
											<template v-if="isOn(tool)">Not active in replies — {{ lowerFirst(tool.prerequisite.reason) }}</template>
											<template v-else>{{ tool.prerequisite.reason }}</template>
										</p>
									</div>
									<Button
										v-if="tool.settingsLink"
										size="sm"
										variant="outline"
										icon-right="lucide-arrow-right"
										class="touch-target w-full shrink-0 select-none transition-transform duration-100 active:scale-[0.97] sm:w-auto motion-reduce:transform-none"
										:label="tool.settingsLink.label"
										@click="openSettings(tool.settingsLink.tab)"
									/>
								</div>

								<div
									v-if="tool.fields.length"
									:id="fieldsId(tool)"
									:inert="!openFields.has(tool.name)"
									class="col-span-full grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong sm:col-span-2 sm:col-start-2 motion-reduce:transition-none"
									:class="openFields.has(tool.name) ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
								>
									<div class="overflow-hidden">
										<ToolFields
											:tool="tool"
											:saving="isSavingConfig(tool)"
											:busy="saving.has(tool.name)"
											:save-error="configErrors.get(tool.name)"
											@dirty-change="(dirty) => setDirty(tool.name, dirty)"
											@save="(config) => save(tool, { config }, `${tool.label} settings saved`, 'fields')"
										/>
									</div>
								</div>
							</div>
						</li>
					</ul>
					<p
						v-if="group.category === 'automation'"
						class="flex items-start gap-1.5 pt-0.5 text-p-xs transition-colors duration-150 motion-reduce:transition-none"
						:class="bothSchedulesOff ? 'text-ink-amber-8' : 'text-ink-gray-6'"
						data-slot="schedules-footnote"
					>
						<span v-if="bothSchedulesOff" class="lucide-circle-pause mt-0.5 size-3.5 shrink-0 text-ink-amber-8" aria-hidden="true" />
						<span>{{ bothSchedulesOff ? "All saved Schedules are paused while both tools are off." : "Turning off both schedule tools pauses all saved Schedules." }}</span>
					</p>
				</section>
			</div>
		</div>
	</div>
</template>
