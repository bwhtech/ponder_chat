<script setup lang="ts">
import { toast } from "frappe-ui";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { client, unwrap } from "../../api";
import { adminTitle } from "../../brand";
import WelcomeArt from "../../onboarding/WelcomeArt.vue";
import { isMobile } from "../lib/viewport";
import { counts, guideTeams, settingsOpen, viewer } from "../store";

const props = defineProps<{ area: "org" | "team" }>();
const team = props.area === "team";
const route = useRoute();
const router = useRouter();
const home = team ? "/teams" : "/";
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
const tasks = computed(() =>
	team
		? [
				{ label: "Open Teams", path: "/teams" },
				{ label: "View team members", path: currentTeam.value ? "/teams/" + encodeURIComponent(currentTeam.value.id) : "" },
			]
		: [
				{ label: "Open the overview", path: "/" },
				{ label: "Configure your system", path: "/settings" },
				{ label: counts.pendingRequests ? "Review credit requests" : "Find credit requests", path: "/requests" },
			],
);
const complete = (path: string) => visited.value.has(path);
const done = computed(() => tasks.value.filter((task) => complete(task.path)).length);
const finished = computed(() => done.value === tasks.value.length);
const visible = computed(() => !dismissed.value && (!team || guideTeams.value.length > 0));
const title = computed(() => (finished.value ? "You’re all set" : team ? "You’re a team admin" : `Welcome to ${adminTitle.value}`));
const description = computed(() =>
	finished.value
		? "Your team’s chats stay private."
		: team
			? "Open a team to see members, manage invitations and add people."
			: "Open Settings from your account menu to manage daily credits, branding and sign-in. Chats stay private.",
);

// Desktop opens a dialog without changing the route. Phones navigate to /settings.
watch(settingsOpen, (open) => {
	if (open && !team) visited.value.add("/settings");
});
watch(
	() => route.path,
	(path) => {
		visited.value.add(path);
		if (team && path.startsWith("/teams/")) selected.value = String(route.params.id);
		if (path !== home && (isMobile.value || !tasks.value.some((task) => task.path === path))) expanded.value = false;
	},
	{ immediate: true },
);

function dismiss() {
	if (!visible.value) return;
	dismissed.value = true;
	void unwrap(client.api.me.onboarding.$put({ json: { area: props.area } }, { init: { keepalive: true } })).catch(() =>
		toast.error("Couldn’t save your choice. You may see this guide again."),
	);
}
function afterLeave() {
	// Keep the rail in place through the exit.
	if (dismissed.value && viewer.value?.guide === props.area) delete viewer.value.guide;
}
function escape(event: KeyboardEvent) {
	if (event.key !== "Escape" || event.defaultPrevented || settingsOpen.value || !visible.value || !expanded.value || document.querySelector('[role="dialog"], [role="menu"]'))
		return;
	expanded.value = false;
	toggle.value?.focus();
}
onMounted(() => document.addEventListener("keydown", escape));
onUnmounted(() => document.removeEventListener("keydown", escape));
</script>

<template>
	<Transition name="guide" appear @after-leave="afterLeave">
		<aside
			v-if="visible"
			aria-label="Getting started"
			class="guide fixed z-30 overflow-auto rounded-6 border border-outline-gray-1 bg-surface-elevation-1 text-ink-gray-9 shadow-xl"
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
						:key="task.path"
						class="flex min-h-11 w-full items-center gap-2.5 rounded-4 px-2 text-start text-base-medium enabled:can-hover:hover:bg-surface-gray-1 disabled:text-ink-gray-6"
						:aria-haspopup="task.path === '/settings' && !isMobile ? 'dialog' : undefined"
						:disabled="complete(task.path) && task.path !== '/settings'"
						@click="router.push(task.path)"
					>
						<span v-if="complete(task.path)" class="lucide-circle-check size-[18px] text-ink-green-6" aria-hidden="true" />
						<span v-else class="size-4 rounded-full border border-outline-gray-3" aria-hidden="true" />
						{{ task.label }}
						<span v-if="complete(task.path)" class="sr-only">Completed</span>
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
/* Reserve space beside the page on wide screens, including while following steps. */
@media (min-width: 1280px) {
	.guide-expanded {
		inset: 0 0 0 auto;
		max-height: 100dvh;
		border-width: 0 0 0 1px;
		border-radius: 0;
		box-shadow: none;
	}
}
@media (max-width: 767px) {
	.guide {
		bottom: calc(76px + env(safe-area-inset-bottom));
		max-height: calc(100dvh - 96px - env(safe-area-inset-bottom) - env(safe-area-inset-top));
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
