<script setup lang="ts">
import type { UIMessage } from "ai";
import { computed } from "vue";
import { plural } from "./numbers";
import { replySources, sourceCount } from "./reply-sources";
import { closePanel, panelItem, viewReplySources } from "./side-panel/panel";

/**
 * "4 sources" under a reply that used the web: opens the list of them in the side panel, and
 * closes it again. A reply from the workspace's documents alone has no button, as the pages it
 * cites are already under its text (workspaces/SourceCitations.vue).
 */
const props = defineProps<{ message: UIMessage; workspaceId?: string | null }>();
const sources = computed(() => replySources(props.message));
const total = computed(() => sourceCount(sources.value));
const onWeb = computed(() => sources.value.cited.length + sources.value.found.length > 0);
const isOpen = computed(() => panelItem.value?.key === `reply-sources:${props.message.id}`);

function toggle() {
	if (isOpen.value) closePanel();
	else viewReplySources({ messageId: props.message.id, sources: sources.value, total: total.value, workspaceId: props.workspaceId ?? null });
}
</script>

<template>
	<button
		v-if="onWeb"
		type="button"
		data-slot="reply-sources"
		:aria-expanded="isOpen"
		class="touch-target ml-1 [@media(pointer:coarse)]:ml-3 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-4 px-1.5 text-p-sm tabular-nums text-ink-gray-6 transition-[color,background-color,transform] duration-150 ease-out-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 active:scale-[0.97] active:bg-surface-gray-3 aria-expanded:bg-surface-gray-2 aria-expanded:text-ink-gray-8 can-hover:hover:bg-surface-gray-2 can-hover:hover:text-ink-gray-8 motion-reduce:transition-none motion-reduce:active:scale-100"
		@click="toggle"
	>
		<span class="lucide-globe size-3.5 shrink-0" aria-hidden="true" />{{ plural(total, "source") }}
	</button>
</template>
