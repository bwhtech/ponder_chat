<script setup lang="ts">
import { Button, Progress } from "frappe-ui";
import { computed } from "vue";
import { when } from "../dates";
import { count } from "../numbers";
import { readyAt, typeLabel } from "./document-log";
import { failureCause, failureReason, fileSize, progressPercent, statusLabel, type LogEntry, type WorkspaceDocument } from "./documents";

/**
 * The top of a document's Details, what most people open them for: its type, pages and size
 * ("PDF · 398 pages · 2.3 MB"); its status, with a bar while it is Indexing, when it became
 * Ready, or why it failed and "Try again"; and, while it is Indexing, what is done now.
 * "Open file" shows the file in the panel. The status and the pages come with the document;
 * the time comes from its log (`log`).
 * The panel's stand-in draws it too, with no log and its buttons off (`standIn`).
 */
const props = defineProps<{ document: WorkspaceDocument; log: LogEntry[] | null; retrying?: boolean; standIn?: boolean }>();
const emit = defineEmits<{ retry: []; open: [] }>();

/** "PDF · 398 pages · 2.3 MB". */
const facts = computed(() => {
	const pages = props.document.pages;
	const pagesText = pages === null ? "" : `${count(pages)} ${pages === 1 ? "page" : "pages"}`;
	return [typeLabel(props.document.mediaType) ?? "", pagesText, fileSize(props.document.size)].filter((part) => part !== "");
});
const percent = computed(() => (props.document.status === "reading" ? progressPercent(props.document.progress) : null));
const ready = computed(() => (props.document.status === "ready" && props.log ? readyAt(props.log) : null));
/** What RAG Max does now, such as "Read 12/40 pages, 3 with vision". */
const stage = computed(() => (props.document.status === "reading" ? (props.document.progress?.stage ?? null) : null));
const cause = computed(() => (props.document.status === "failed" ? failureCause(props.document.error) : null));
</script>

<template>
	<section class="space-y-4" aria-label="Summary" data-slot="document-summary">
		<p class="text-p-sm tabular-nums text-ink-gray-6" data-slot="document-facts">
			{{ facts.join(" · ") }}
		</p>

		<div data-slot="document-status" :data-status="document.status">
			<template v-if="document.status === 'failed'">
				<p class="text-base text-ink-red-6">{{ failureReason(document.error) }}</p>
				<p v-if="cause" class="mt-0.5 break-words text-p-sm text-ink-gray-6" data-slot="document-cause">{{ cause }}</p>
			</template>
			<p v-else class="text-base tabular-nums text-ink-gray-8" data-slot="document-progress">
				{{ statusLabel(document) }}<span v-if="ready" class="text-ink-gray-6">{{ ` · ${when(ready)}` }}</span>
			</p>
			<Progress v-if="percent !== null" :value="percent" size="md" class="mt-2.5" :aria-label="statusLabel(document)" />
		</div>

		<p v-if="stage" class="text-p-sm tabular-nums text-ink-gray-6" data-slot="document-stage">{{ stage }}</p>

		<div class="flex flex-wrap gap-2 [@media(pointer:coarse)]:gap-3">
			<Button
				v-if="document.status === 'failed'"
				variant="solid"
				theme="gray"
				icon-left="lucide-rotate-ccw"
				label="Try again"
				class="touch-target"
				:loading="retrying"
				:disabled="standIn"
				@click="emit('retry')"
			/>
			<Button icon-left="lucide-eye" label="Open file" class="touch-target" :disabled="standIn" @click="emit('open')" />
		</div>
	</section>
</template>
