<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { me } from "../../account";
import { client, unwrap } from "../../api";
import { adminTitle } from "../../brand";
import WelcomeArt from "../../onboarding/WelcomeArt.vue";
import { openSettings, settings, type SettingsTab } from "../../settings/state";
import { toast } from "../../toasts";
import { isMobile } from "../lib/viewport";
import { counts, guideTeams, viewer } from "../store";

const props = defineProps<{ area: "org" | "team" }>();
const team = props.area === "team";
const homeKey = team ? "teams" : "overview";
const dismissed = ref(false);
const expanded = defineModel<boolean>("expanded", { required: true });
const visited = ref(new Set<string>());
const selected = ref("");
watch(
	guideTeams,
	(teams) => {
		if (!teams.some((item) => item.id === selected.value)) selected.value = teams[0]?.id ?? "";
	},
	{ immediate: true },
);
const toggle = ref<HTMLButtonElement>();
const currentTeam = computed(() => guideTeams.value.find((t) => t.id === selected.value) ?? guideTeams.value[0]);

interface GuideTask {
	key: string;
	label: string;
	tab: SettingsTab;
	item?: string | null;
}

const tasks = computed<GuideTask[]>(() =>
	team
		? [
				{ key: "teams", label: "Open Teams", tab: "teams", item: null },
				{ key: "team-detail", label: "View team members", tab: "teams", item: currentTeam.value?.id ?? null },
			]
		: [
				{ key: "overview", label: "Open the overview", tab: "overview" },
				{ key: "general", label: "Configure your system", tab: "general" },
				{ key: "requests", label: counts.pendingRequests ? "Review credit requests" : "Find credit requests", tab: "requests" },
			],
);

const complete = (key: string) => visited.value.has(key);
const done = computed(() => tasks.value.filter((task) => complete(task.key)).length);
const finished = computed(() => done.value === tasks.value.length);
const visible = computed(() => !dismissed.value && (!team || guideTeams.value.length > 0));
const title = computed(() => (finished.value ? "You’re all set" : team ? "You’re a team admin" : `Welcome to ${adminTitle.value}`));
const description = computed(() =>
	finished.value
		? "Your team’s chats stay private."
		: team
			? "Open a team to see members, manage invitations and add people."
			: "Manage daily credits, branding and sign-in right inside Settings. Chats stay private.",
);

watch(
	[() => settings.tab, () => settings.team],
	([currentTab, activeTeam]) => {
		const stepKey = team && currentTab === "teams" && activeTeam ? "team-detail" : currentTab;
		visited.value.add(stepKey);
		if (team && activeTeam) selected.value = activeTeam;
		if (stepKey !== homeKey && (isMobile.value || !tasks.value.some((task) => task.key === stepKey))) expanded.value = false;
	},
	{ immediate: true },
);

function go(task: GuideTask) {
	openSettings(task.tab, task.item ?? null);
}

function dismiss() {
	if (!visible.value) return;
	dismissed.value = true;
	void unwrap(client.api.me.onboarding.$put({ json: { area: props.area } }, { init: { keepalive: true } })).catch(() =>
		toast.error("Couldn’t save your choice. You may see this guide again."),
	);
}
function afterLeave() {
	if (dismissed.value) {
		if (me.value?.guide === props.area) delete me.value.guide;
		if (viewer.value?.guide === props.area) delete viewer.value.guide;
	}
}
function escape(event: KeyboardEvent) {
	if (event.key !== "Escape" || event.defaultPrevented || !visible.value || !expanded.value || document.querySelector('[role="menu"]')) return;
	event.preventDefault();
	event.stopPropagation();
	expanded.value = false;
	toggle.value?.focus();
}
onMounted(() => document.addEventListener("keydown", escape, true));
onUnmounted(() => document.removeEventListener("keydown", escape, true));
</script>

<template>
	<Transition name="guide" appear @after-leave="afterLeave">
		<aside
			v-if="visible"
			aria-label="Getting started"
			class="guide fixed z-40 overflow-auto rounded-6 border border-outline-gray-1 bg-surface-elevation-1 text-ink-gray-9 shadow-xl"
			:class="expanded ? 'guide-expanded w-[310px]' : 'w-60'"
		>
			<button ref="toggle" type="button" class="flex min-h-12 w-full items-center gap-2 px-4 text-base-medium" :aria-expanded="expanded" @click="expanded = !expanded">
				<span class="lucide-book-open size-4" aria-hidden="true" />
				Getting started
				<span class="ms-auto text-sm font-normal tabular-nums text-ink-gray-6" aria-live="polite">{{ done }} of {{ tasks.length }}</span>
				<span
					class="lucide-chevron-down size-4 transition-transform duration-[160ms] ease-out-strong motion-reduce:transition-none"
					:class="{ 'rotate-180': !expanded }"
					aria-hidden="true"
				/>
			</button>
			<div v-if="expanded" class="px-4 pb-4">
				<WelcomeArt scene="peak" class="rounded-t-4" />
				<h2 class="mt-3 break-words text-xl-semibold">{{ title }}</h2>
				<p class="mt-2 text-pretty text-p-sm text-ink-gray-6">{{ description }}</p>
				<select
					v-if="team && guideTeams.length > 1"
					v-model="selected"
					class="mt-4 min-h-10 w-full rounded-4 border border-outline-gray-2 bg-surface-base text-base"
					aria-label="Choose team"
				>
					<option v-for="item in guideTeams" :key="item.id" :value="item.id">{{ item.name }}</option>
				</select>
				<div class="my-3">
					<button
						v-for="task in tasks"
						:key="task.key"
						class="flex min-h-11 w-full items-center gap-2.5 rounded-4 px-2 text-start text-base-medium enabled:can-hover:hover:bg-surface-gray-1 disabled:text-ink-gray-6"
						:disabled="complete(task.key) && task.key !== 'general'"
						@click="go(task)"
					>
						<span v-if="complete(task.key)" class="lucide-circle-check size-[18px] text-ink-green-6" aria-hidden="true" />
						<span v-else class="size-4 rounded-full border border-outline-gray-3" aria-hidden="true" />
						{{ task.label }}
						<span v-if="complete(task.key)" class="sr-only">Completed</span>
						<span v-else class="lucide-chevron-right ms-auto size-4 text-ink-gray-5" aria-hidden="true" />
					</button>
				</div>
				<button class="min-h-10 w-full rounded-4 text-base-medium text-ink-gray-6 can-hover:hover:bg-surface-gray-1" @click="dismiss">
					{{ finished ? "Done" : "Dismiss guide" }}
				</button>
			</div>
		</aside>
	</Transition>
</template>

<style scoped>
.guide {
	right: 16px;
	bottom: 16px;
	max-width: calc(100vw - 32px);
	max-height: calc(100dvh - 32px);
	transform-origin: bottom right;
}
@media (max-width: 767px) {
	.guide {
		bottom: calc(16px + env(safe-area-inset-bottom));
		max-height: calc(100dvh - 32px - env(safe-area-inset-bottom) - env(safe-area-inset-top));
	}
}
.guide-enter-active,
.guide-leave-active {
	transition:
		opacity 220ms var(--ease-out-strong),
		transform 220ms var(--ease-out-strong);
}
.guide-leave-active {
	transition-duration: 140ms;
	pointer-events: none;
}
.guide-enter-from,
.guide-leave-to {
	opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
	.guide-enter-from,
	.guide-leave-to {
		transform: translateY(8px);
	}
}
</style>
