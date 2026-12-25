<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { brandName } from "../brand";
import { ACCEPTED_DOCUMENTS, type WorkspaceDocument } from "./documents";
import type { DocumentsHandle } from "./handles";
import { setupStep, type SetupStep } from "./onboarding";
import { dismissFailedUploads, pickedFiles, useDocumentUpload, workspaceUploadQueue } from "./upload";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * The workspace's section "Sources" on its page (the files are one kind of source; each one is
 * still a document): how many there are, on one card that opens the Sources side panel
 * (SourcesPanel.vue). The panel is the one place that lists them, shows an upload's progress and
 * why one failed, opens, retries or deletes a document, and has Upload. The page uploads only the
 * first files, from the empty card, and files dropped on it; both open the panel too.
 */
/** `compact`: the card is a row, in a one-column page (WorkspaceAbout.vue). */
/** `folded`: on a phone, one row in the page's "Set up" group (WorkspaceAbout.vue), whose heading is read, not shown. */
const props = defineProps<{ workspaceId: string; documents: WorkspaceDocument[]; editable: boolean; dropping: boolean; compact?: boolean; folded?: boolean }>();
const emit = defineEmits<{ changed: [documents: WorkspaceDocument[]]; browse: [from: HTMLElement | null] }>();

const picker = ref<HTMLInputElement>();
const section = ref<HTMLElement>();
const { items, activeCount } = workspaceUploadQueue(() => props.workspaceId);
const { uploading, upload } = useDocumentUpload(
	() => props.workspaceId,
	() => props.documents,
	(documents) => emit("changed", documents),
	{ onUpload: browse },
);
const picked = (event: Event) => void upload(pickedFiles(event));
// Coming back to the workspace does not show an old failure again.
onBeforeUnmount(() => dismissFailedUploads(props.workspaceId));

const failedUploads = computed(() => items.value.filter((item) => item.status === "failed").length);
const failedCount = computed(() => props.documents.filter((doc) => doc.status === "failed").length + failedUploads.value);
const readingCount = computed(() => props.documents.filter((doc) => doc.status === "reading").length);
/** Nothing to open the panel for yet: the card uploads the first files. */
const empty = computed(() => !props.documents.length && !failedUploads.value);
const browseLabel = computed(() => {
	if (activeCount.value) return `View upload progress (${activeCount.value} remaining)`;
	if (!props.documents.length) return "View failed uploads";
	return props.documents.length === 1 ? "View 1 source" : `View all ${props.documents.length} sources`;
});

const step = computed<SetupStep>(() => {
	const upload = setupStep("documents");
	if (empty.value) return upload;
	const description = props.documents.length ? `${brandName.value} answers from these files.` : "See why, then upload them again.";
	return { ...upload, action: browseLabel.value, description };
});

/** Opens the Sources panel. Closing it gives focus back to the card. */
function browse() {
	emit("browse", section.value?.querySelector<HTMLElement>("article button") ?? null);
}

defineExpose({ upload } satisfies DocumentsHandle);
</script>

<template>
	<section ref="section" class="flex flex-col gap-1 sm:gap-3" :class="{ 'max-sm:gap-0': folded }" aria-labelledby="workspace-documents-heading" data-slot="workspace-documents">
		<div class="flex h-7 items-center gap-1.5" :class="{ 'max-sm:sr-only': folded }">
			<h2 id="workspace-documents-heading" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Sources</h2>
			<span v-if="failedCount > 0" class="rounded-full bg-surface-red-2 px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink-red-7" data-slot="sources-failed-count"
				>{{ failedCount }} failed</span
			>
			<span
				v-if="readingCount > 0"
				class="rounded-full bg-surface-amber-2 px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink-amber-8 dark:text-ink-amber-7"
				data-slot="sources-reading-count"
				>{{ readingCount }} indexing</span
			>
			<input
				v-if="editable && empty"
				ref="picker"
				type="file"
				class="hidden"
				multiple
				:accept="ACCEPTED_DOCUMENTS"
				aria-label="Upload files"
				data-slot="document-picker"
				@change="picked"
			/>
		</div>

		<WorkspaceSetupCard
			class="flex-1"
			:step="step"
			untitled
			:filled="!empty"
			:compact="compact"
			:art-size="compact ? 'sm' : undefined"
			:busy="empty && (uploading > 0 || activeCount > 0)"
			:dropping="dropping"
			:data-slot="empty ? 'document-upload-area' : 'sources-browse-all'"
			@act="empty ? picker?.click() : browse()"
		/>
	</section>
</template>
