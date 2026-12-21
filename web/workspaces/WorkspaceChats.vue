<script setup lang="ts">
import { computed, ref } from "vue";
import { when, whenShort } from "../dates";
import { useThreads, type ThreadSummary } from "../threads";
import WorkspaceSetupArt from "./WorkspaceSetupArt.vue";

/** Maximum recent chats shown inline before progressive disclosure opens the searchable Chats panel. */
const CHAT_PREVIEW_LIMIT = 5;

/**
 * "Your chats": the person's own chats in this workspace, newest first (the page's
 * useWorkspaceThreads). Shows up to five recent chats inline as de-boxed flush rows, with a
 * "View all N chats" button that opens the searchable Chats list in the side panel. When there
 * are no chats yet, renders a quiet monochromatic empty state.
 */
const props = defineProps<{ chats: readonly ThreadSummary[]; shared: boolean; workspaceName?: string }>();
const emit = defineEmits<{ open: [id: string]; browse: [from: HTMLElement | null] }>();

const { prefetch } = useThreads();
const browseButton = ref<HTMLButtonElement>();
const hasMore = computed(() => props.chats.length > CHAT_PREVIEW_LIMIT);
const visibleChats = computed(() => (hasMore.value ? props.chats.slice(0, CHAT_PREVIEW_LIMIT) : props.chats));
const emptyTitle = computed(() => (props.workspaceName ? `No chats in ${props.workspaceName} yet` : "No chats yet"));
const emptyHint = computed(() => (props.shared ? "Ask a question above to start one. Your chats stay private to you." : "Ask a question above to start your first chat."));
</script>

<template>
	<section class="space-y-2.5" aria-labelledby="workspace-chats-heading" data-slot="workspace-chats">
		<div class="flex h-7 items-center justify-between gap-3">
			<h2 id="workspace-chats-heading" class="text-base-semibold text-ink-gray-9">Your chats</h2>
			<p v-if="shared" class="flex items-center gap-1.5 text-xs text-ink-gray-6" data-slot="workspace-chats-private">
				<span class="lucide-lock size-3 shrink-0" aria-hidden="true" />
				Chats are never shared
			</p>
		</div>

		<template v-if="chats.length">
			<ul class="-mx-2 divide-y divide-outline-gray-1/60">
				<li v-for="chat in visibleChats" :key="chat.id">
					<button
						type="button"
						class="flex min-h-11 w-full items-start gap-2.5 rounded-4 px-2 py-2.5 text-left transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 motion-reduce:transition-none sm:h-10 sm:min-h-0 sm:items-center sm:py-0"
						@click="emit('open', chat.id)"
						@pointerenter="prefetch(chat.id)"
						@focus="prefetch(chat.id)"
					>
						<span class="mt-0.5 flex size-5 shrink-0 items-center justify-center sm:mt-0" aria-hidden="true">
							<span class="lucide-message-circle size-4 text-ink-gray-5" />
						</span>
						<span class="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug text-ink-gray-8 sm:line-clamp-none sm:truncate sm:leading-normal">{{ chat.title }}</span>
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
				class="flex w-full items-center justify-between gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 px-3 py-2 text-left text-xs font-medium text-ink-gray-8 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 motion-reduce:transition-none"
				data-slot="chats-browse-all"
				@click="emit('browse', browseButton ?? null)"
			>
				<span class="truncate">View all {{ chats.length }} chats</span>
				<span class="lucide-chevron-right size-3.5 shrink-0 text-ink-gray-6" aria-hidden="true" />
			</button>
		</template>

		<div v-else class="group flex items-center gap-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1/40 p-2.5 pe-4" data-slot="workspace-chats-empty">
			<WorkspaceSetupArt kind="chats" size="md" />
			<div class="min-w-0 flex-1">
				<p class="text-sm font-medium text-ink-gray-9">{{ emptyTitle }}</p>
				<p class="mt-0.5 text-pretty text-xs text-ink-gray-6">{{ emptyHint }}</p>
			</div>
		</div>
	</section>
</template>
