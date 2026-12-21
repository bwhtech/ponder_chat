<script setup lang="ts">
import { when, whenShort } from "../dates";
import { useThreads, type ThreadSummary } from "../threads";

/**
 * "Your chats": the person's own chats in this workspace, newest first (the page's
 * useWorkspaceThreads), once there is one. A chat stays its writer's own, also in a shared
 * workspace, so nobody else's chats are listed; where other people use the workspace
 * (`shared`), the heading says so. The list is the server's for this workspace, so older chats
 * show however many newer ones are elsewhere.
 */
defineProps<{ chats: readonly ThreadSummary[]; shared: boolean }>();
const emit = defineEmits<{ open: [id: string] }>();

const { prefetch } = useThreads();
</script>

<template>
	<section v-if="chats.length" class="space-y-1.5" aria-labelledby="workspace-chats-heading" data-slot="workspace-chats">
		<div class="flex h-7 items-center justify-between gap-3">
			<h2 id="workspace-chats-heading" class="text-base-semibold text-ink-gray-9">Your chats</h2>
			<p v-if="shared" class="flex items-center gap-1.5 text-xs text-ink-gray-6" data-slot="workspace-chats-private">
				<span class="lucide-lock size-3 shrink-0" aria-hidden="true" />
				Chats are never shared
			</p>
		</div>
		<ul class="-mx-2 space-y-0.5">
			<li v-for="chat in chats" :key="chat.id">
				<button
					type="button"
					class="flex min-h-11 w-full items-start gap-2.5 rounded-4 px-2 py-2.5 text-left transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 motion-reduce:transition-none sm:h-9 sm:min-h-0 sm:items-center sm:py-0"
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
	</section>
</template>
