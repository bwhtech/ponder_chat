<script setup lang="ts">
import { Button, Skeleton } from "frappe-ui";
import { computed, ref } from "vue";
import { when, whenShort } from "../dates";
import { phone } from "../phone";
import { useThreads, type ThreadSummary } from "../threads";
import WorkspaceSetupArt from "./WorkspaceSetupArt.vue";

/** Maximum recent chats shown inline before progressive disclosure opens the searchable Chats panel. */
const CHAT_PREVIEW_LIMIT = 5;
/** On a phone, three: the sections below stay within reach. */
const PHONE_PREVIEW_LIMIT = 3;

/**
 * "Your chats": the person's own chats in this workspace, newest first (the page's
 * useWorkspaceThreads). Shows up to five recent chats inline as de-boxed flush rows, with a
 * "View all N chats" button that opens the searchable Chats list in the side panel. When there
 * are no chats yet, renders a quiet monochromatic empty state; when the list could not load,
 * says so and offers Try again, so a failure never reads as "no chats".
 */
const props = defineProps<{
	chats: readonly ThreadSummary[];
	shared: boolean;
	workspaceName?: string;
	failed?: boolean;
	loading?: boolean;
	loadingRows?: number;
	retrying?: boolean;
}>();
const emit = defineEmits<{ open: [id: string]; browse: [from: HTMLElement | null]; retry: [] }>();

const { prefetch } = useThreads();
const browseButton = ref<HTMLButtonElement>();
const limit = computed(() => (phone.value ? PHONE_PREVIEW_LIMIT : CHAT_PREVIEW_LIMIT));
const hasMore = computed(() => props.chats.length > limit.value);
const visibleChats = computed(() => (hasMore.value ? props.chats.slice(0, limit.value) : props.chats));
const emptyTitle = "No chats yet";
const emptyHint = "Ask a question to start one.";
</script>

<template>
	<section class="space-y-1 sm:space-y-2.5" aria-labelledby="workspace-chats-heading" data-slot="workspace-chats">
		<div class="flex h-7 items-center justify-between gap-3">
			<h2 id="workspace-chats-heading" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Your chats</h2>
			<p v-if="shared" class="flex items-center gap-1.5 text-xs text-ink-gray-6" data-slot="workspace-chats-private">
				<span class="lucide-lock size-3 shrink-0" aria-hidden="true" />
				Private
			</p>
		</div>

		<!-- Still asked for: rows hold the place, so the list does not push the page down when it comes. Three, or
		     one (`loadingRows`) when the person's own list has none here, where "No chats yet" is the likely answer. -->
		<div v-if="loading && !chats.length" class="space-y-0 sm:space-y-1" aria-hidden="true" data-slot="workspace-chats-loading">
			<div v-for="width in ['w-56', 'w-44', 'w-52'].slice(0, loadingRows ?? 3)" :key="width" class="flex h-11 items-center gap-2.5 sm:h-10">
				<span class="flex size-5 shrink-0 items-center justify-center"><Skeleton class="size-4 rounded-full" /></span>
				<Skeleton :class="['h-3.5 max-w-[60%] rounded-4', width]" />
				<Skeleton class="ml-auto h-3 w-6 shrink-0 rounded-4 sm:w-16" />
			</div>
		</div>

		<template v-else-if="chats.length">
			<ul class="-mx-2 sm:divide-y sm:divide-outline-gray-1/60">
				<li v-for="chat in visibleChats" :key="chat.id">
					<button
						type="button"
						class="flex min-h-11 w-full items-start gap-2.5 rounded-4 px-2 py-3 text-left transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 active:duration-0 motion-reduce:transition-none sm:h-10 sm:min-h-0 sm:items-center sm:py-0"
						@click="emit('open', chat.id)"
						@pointerenter="prefetch(chat.id)"
						@focus="prefetch(chat.id)"
					>
						<span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
							<span class="lucide-message-circle size-4 text-ink-gray-5" />
						</span>
						<span class="line-clamp-2 min-w-0 flex-1 text-sm font-medium max-sm:text-base leading-snug text-ink-gray-8 sm:line-clamp-none sm:truncate sm:leading-normal">{{
							chat.title
						}}</span>
						<span class="mt-0.5 shrink-0 text-xs tabular-nums text-ink-gray-6 sm:mt-0" :aria-label="when(chat.updatedAt)">
							<span class="sm:hidden" aria-hidden="true">{{ whenShort(chat.updatedAt) }}</span>
							<span class="hidden sm:inline" aria-hidden="true">{{ when(chat.updatedAt) }}</span>
						</span>
					</button>
				</li>
			</ul>

			<button
				v-if="hasMore"
				ref="browseButton"
				type="button"
				class="flex w-full items-center justify-between gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 px-3 py-2 text-left text-xs font-medium text-ink-gray-8 active:duration-0 max-sm:-mx-2 max-sm:w-[calc(100%+1rem)] max-sm:min-h-11 max-sm:!mt-0 max-sm:border-0 max-sm:bg-transparent max-sm:pl-[38px] max-sm:pr-1 max-sm:text-base max-sm:text-ink-gray-7 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 motion-reduce:transition-none"
				data-slot="chats-browse-all"
				@click="emit('browse', browseButton ?? null)"
			>
				<span class="truncate">View all {{ chats.length }} chats</span>
				<span class="lucide-chevron-right size-3.5 shrink-0 text-ink-gray-6 max-sm:size-4" aria-hidden="true" />
			</button>
		</template>

		<div v-else-if="failed" class="flex min-h-11 items-center gap-2.5" role="alert" data-slot="workspace-chats-failed">
			<span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true"><span class="lucide-circle-alert size-4 text-ink-gray-5" /></span>
			<p class="min-w-0 flex-1 text-sm text-ink-gray-7 max-sm:text-base">Chats could not load.</p>
			<Button variant="subtle" label="Try again" :loading="retrying" class="touch-target shrink-0" @click="emit('retry')" />
		</div>

		<div
			v-else
			class="group flex items-center gap-2.5 sm:gap-3 sm:rounded-5 sm:border sm:border-outline-gray-1 sm:bg-surface-gray-1/40 sm:p-2.5 sm:pe-4"
			data-slot="workspace-chats-empty"
		>
			<WorkspaceSetupArt kind="chats" size="md" class="max-sm:hidden" />
			<span class="flex size-5 shrink-0 items-center justify-center sm:hidden" aria-hidden="true"><span class="lucide-message-circle size-4 text-ink-gray-4" /></span>
			<div class="min-w-0 flex-1">
				<p class="text-sm font-medium text-ink-gray-9 max-sm:flex max-sm:min-h-11 max-sm:items-center max-sm:text-base max-sm:font-normal max-sm:text-ink-gray-6">
					{{ emptyTitle }}
				</p>
				<p class="mt-0.5 text-pretty text-xs text-ink-gray-6 max-sm:hidden">{{ emptyHint }}</p>
			</div>
		</div>
	</section>
</template>
