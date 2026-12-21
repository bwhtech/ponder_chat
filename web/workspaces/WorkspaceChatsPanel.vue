<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, ref } from "vue";
import { when, whenShort } from "../dates";
import type { WorkspaceChatsRequest } from "../side-panel/panel";
import { useThreads } from "../threads";

/**
 * All chats of the person in a workspace, shown in the side panel (SidePanel.vue)
 * with a sticky search input at the top. Opening a chat hands off to the shell.
 */
const props = defineProps<{ request: WorkspaceChatsRequest }>();

const query = ref("");
const { prefetch } = useThreads();

const allChats = computed(() => props.request.chats());
const normalizedQuery = computed(() => query.value.trim().toLowerCase());
const visibleChats = computed(() => (normalizedQuery.value ? allChats.value.filter((chat) => chat.title.toLowerCase().includes(normalizedQuery.value)) : allChats.value));
</script>

<template>
	<div class="flex min-h-full flex-col" data-slot="workspace-chats-panel">
		<div class="sticky top-0 z-10 space-y-2 border-b border-outline-gray-1 bg-surface-base px-4 py-3 sm:px-5">
			<div class="relative">
				<span class="lucide-search pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-gray-5" aria-hidden="true" />
				<input
					v-model="query"
					type="search"
					class="h-8 w-full rounded-4 border border-outline-gray-2 bg-surface-gray-1 pl-8 pr-3 text-sm text-ink-gray-9 transition-colors focus:border-outline-gray-4 focus:bg-surface-base focus:outline-none"
					:placeholder="`Search ${allChats.length} ${allChats.length === 1 ? 'chat' : 'chats'}…`"
					aria-label="Search chats"
					data-slot="chats-search"
				/>
			</div>
			<div v-if="request.shared || normalizedQuery" class="flex items-center justify-between gap-2 text-xs text-ink-gray-6">
				<span v-if="normalizedQuery">{{ visibleChats.length }} matching {{ visibleChats.length === 1 ? "chat" : "chats" }}</span>
				<span v-else class="flex items-center gap-1.5" data-slot="workspace-chats-panel-private">
					<span class="lucide-lock size-3 shrink-0" aria-hidden="true" />
					Chats are never shared
				</span>
				<Button v-if="normalizedQuery" variant="ghost" size="sm" label="Clear" @click="query = ''" />
			</div>
		</div>

		<div class="flex-1 px-2 py-2 sm:px-3">
			<ul v-if="visibleChats.length" class="space-y-0.5" data-slot="workspace-chats-panel-list">
				<li v-for="chat in visibleChats" :key="chat.id">
					<button
						type="button"
						class="flex min-h-11 w-full items-start gap-2.5 rounded-4 px-2 py-2.5 text-left transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 motion-reduce:transition-none sm:h-9 sm:min-h-0 sm:items-center sm:py-0"
						@click="request.onOpen(chat.id)"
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

			<div v-else class="flex flex-col items-center gap-2 py-12 text-center" data-slot="workspace-chats-panel-empty">
				<span class="lucide-search size-5 text-ink-gray-4" aria-hidden="true" />
				<p class="text-sm font-medium text-ink-gray-8">{{ normalizedQuery ? "No matching chats" : "No chats yet" }}</p>
				<Button v-if="normalizedQuery" variant="subtle" size="sm" label="Clear search" class="mt-1" @click="query = ''" />
			</div>
		</div>
	</div>
</template>
