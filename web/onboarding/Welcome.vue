<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, onMounted, ref } from "vue";
import { client, unwrap } from "../api";
import { appName } from "../brand";
import { toast } from "../toasts";
import { accessIcon, canEdit, sharedWith } from "../workspaces/access";
import WorkspaceIcon from "../workspaces/icons/WorkspaceIcon.vue";
import { workspaces } from "../workspaces/store";
import WelcomeArt from "./WelcomeArt.vue";

const emit = defineEmits<{ close: [draft?: string, slug?: string] }>();
const dialog = ref<HTMLDialogElement>();
const starters = [
	{ icon: "lucide-mail", title: "Draft a follow-up email", prompt: "Help me write a polite follow-up email after a meeting." },
	{ icon: "lucide-lightbulb", title: "Explain something new", prompt: "Explain how a hot air balloon flies in simple terms." },
];

// The summary has the effective role, but can't tell us who invited someone or which sources are ready.
const scene = computed(() => {
	if (!workspaces.value.length) return "balloon";
	if (workspaces.value.every((w) => w.orgAccess === "ask")) return "observatory";
	return workspaces.value.some((w) => w.orgAccess === "ask") ? "flight" : "plane";
});
const introduction = computed(() => {
	const [only] = workspaces.value;
	if (!only) return "Pick a starting point or write your own message. You can edit it before sending.";
	if (workspaces.value.length > 1) return "Choose a workspace for your first question, or start a chat without one.";
	if (canEdit(only)) return "You can ask questions here and help set up the workspace. Add instructions or sources whenever you’re ready.";
	return only.orgAccess === "ask"
		? "Use your organisation’s workspace for questions about work, or start a chat of your own."
		: "You have access to a shared workspace. Ask a question there or start a chat of your own.";
});

onMounted(() => dialog.value?.showModal());

function finish(draft?: string, slug?: string) {
	if (!dialog.value?.open) return;
	// Release the native focus trap on the click, while the panel fades away.
	dialog.value.close();
	emit("close", draft, slug);
	void unwrap(client.api.me.onboarding.$put({ json: { area: "chat" } }, { init: { keepalive: true } })).catch(() =>
		toast.error("Couldn’t save your choice. You may see this welcome again."),
	);
}
</script>

<template>
	<dialog
		ref="dialog"
		class="welcome fixed inset-0 z-50 m-0 flex h-dvh max-h-none w-full max-w-none overflow-y-auto bg-black-overlay-200 p-4 text-ink-gray-9 backdrop-blur-[3px] dark:bg-black-overlay-700"
		aria-labelledby="welcome-title"
		aria-describedby="welcome-description"
		@keydown.stop
		@click.self="finish()"
		@cancel.prevent="finish()"
	>
		<div class="relative m-auto w-full max-w-[440px] shrink-0 overflow-hidden rounded-7 bg-surface-elevation-1 text-center shadow-xl">
			<WelcomeArt :scene="scene" />
			<button
				class="absolute right-3 top-3 grid size-8 place-items-center rounded-full bg-white/80 text-gray-800 can-hover:hover:bg-white touch-target"
				aria-label="Dismiss welcome"
				@click="finish()"
			>
				<span class="lucide-x size-4" aria-hidden="true" />
			</button>
			<div class="px-5 pb-6 pt-2 sm:px-7">
				<h1 id="welcome-title" class="text-balance break-words text-[24px] font-semibold leading-tight tracking-tight">Welcome to {{ appName }}</h1>
				<p id="welcome-description" class="mx-auto mt-3 max-w-[342px] text-balance text-p-base text-ink-gray-6">{{ introduction }}</p>
				<div class="my-4 max-h-52 divide-y divide-outline-gray-1 overflow-y-auto rounded-5 border border-outline-gray-1 text-start">
					<template v-if="workspaces.length">
						<button v-for="space in workspaces" :key="space.id" class="choice" @click="finish(undefined, space.slug)">
							<WorkspaceIcon :name="space.icon" :fallback="accessIcon(space)" class="size-[18px] shrink-0 text-ink-blue-6" />
							<span class="min-w-0 flex-1">
								<span class="block truncate">{{ space.name }}</span>
								<span class="mt-1 block text-sm font-normal text-ink-gray-6"
									>{{ sharedWith(space) }} · {{ space.access === "owner" ? "Owner" : canEdit(space) ? "Can edit" : "Can ask" }}</span
								>
							</span>
							<span class="lucide-chevron-right size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
						</button>
					</template>
					<template v-else>
						<button v-for="starter in starters" :key="starter.title" class="choice" @click="finish(starter.prompt)">
							<span :class="[starter.icon, 'size-[18px] shrink-0 text-ink-blue-6']" aria-hidden="true" />
							{{ starter.title }}
							<span class="lucide-chevron-right ms-auto size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
						</button>
					</template>
				</div>
				<p class="flex items-center justify-center gap-1.5 text-sm text-ink-gray-6"><span class="lucide-lock-keyhole size-3.5" aria-hidden="true" />Only you can see your chats.</p>
				<Button class="mt-5 min-h-11 w-full" size="md" variant="solid" @click="finish()">
					{{ workspaces.length ? "Chat without a workspace" : "Write my own message" }}
				</Button>
			</div>
		</div>
	</dialog>
</template>

<style scoped>
.welcome::backdrop {
	background: transparent;
}
.choice {
	display: flex;
	align-items: center;
	width: 100%;
	min-height: 48px;
	gap: 12px;
	padding: 12px 14px;
	text-align: start;
	font-size: 14px;
	font-weight: 500;
}
.choice:focus-visible {
	outline-offset: -3px;
}
@media (hover: hover) and (pointer: fine) {
	.choice:hover {
		background: var(--surface-gray-1);
	}
}
.welcome-enter-active,
.welcome-leave-active {
	transition: opacity 220ms var(--ease-out-strong);
}
.welcome-leave-active {
	pointer-events: none;
	transition-duration: 140ms;
}
.welcome-enter-from,
.welcome-leave-to {
	opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
	.welcome-enter-active > div,
	.welcome-leave-active > div {
		transition: transform 220ms var(--ease-out-strong);
	}
	.welcome-leave-active > div {
		transition-duration: 140ms;
	}
	.welcome-enter-from > div,
	.welcome-leave-to > div {
		transform: translateY(8px) scale(0.98);
	}
}
</style>
