<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, onBeforeUnmount, ref } from "vue";
import { count } from "../numbers";
import { panelItem } from "../side-panel/panel";
import DocumentRow from "./DocumentRow.vue";
import { ACCEPTED_DOCUMENTS, sortDocumentsForDisplay, type WorkspaceDocument } from "./documents";
import type { DocumentsHandle } from "./handles";
import { setupStep } from "./onboarding";
import { useOpenDocument } from "./open-document";
import { dismissFailedUploads, pickedFiles, useDocumentUpload, workspaceUploadQueue } from "./upload";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

const PREVIEW_LIMIT = 3;

/**
 * The workspace's section "Sources" on its page (the files are one kind of source; each one is
 * still a document): its first few files by name, which open them, with Upload and a button that
 * opens the Sources side panel (SourcesPanel.vue) under them. With none yet, the setup card uploads
 * the first ones: a card always means an empty section, as in Instructions and Connectors. The
 * panel is the one place that shows an upload's progress and why one failed, and retries or
 * deletes a document. Files dropped on the page upload too, and any upload opens the panel.
 */
/** `compact`: the empty card is a row, in a one-column page (WorkspaceAbout.vue). */
/** `folded`: on a phone, one row in the page's "Set up" group (WorkspaceAbout.vue), whose heading is read, not shown. */
const props = defineProps<{ workspaceId: string; documents: WorkspaceDocument[]; editable: boolean; dropping: boolean; compact?: boolean; folded?: boolean }>();
const emit = defineEmits<{ changed: [documents: WorkspaceDocument[]]; browse: [from: HTMLElement | null] }>();

const picker = ref<HTMLInputElement>();
const section = ref<HTMLElement>();
const open = useOpenDocument(() => props.workspaceId);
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
const previewed = computed(() => sortDocumentsForDisplay(props.documents).slice(0, PREVIEW_LIMIT));
const moreCount = computed(() => props.documents.length - previewed.value.length);
/** Nothing to open the panel for yet: the card uploads the first files. */
const empty = computed(() => !props.documents.length && !failedUploads.value);
const browseLabel = computed(() => {
	if (activeCount.value) return `View progress (${activeCount.value} left)`;
	return props.documents.length ? "View sources" : "View failed uploads";
});

const sourcesOpen = computed(() => panelItem.value?.type === "sources");
const UPLOAD = computed(() => setupStep("documents"));

/** Opens the Sources panel. Closing it gives focus back to its button, or to the section when the first upload replaces the card. */
function browse() {
	emit("browse", section.value?.querySelector<HTMLElement>("[data-slot=sources-browse-all]") ?? section.value ?? null);
}

defineExpose({ upload } satisfies DocumentsHandle);
</script>

<template>
	<section
		ref="section"
		class="flex flex-col gap-1 focus:outline-none sm:gap-3"
		:class="{ 'max-sm:gap-0': folded }"
		tabindex="-1"
		aria-labelledby="workspace-documents-heading"
		data-slot="workspace-documents"
	>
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
			<input v-if="editable" ref="picker" type="file" class="hidden" multiple :accept="ACCEPTED_DOCUMENTS" aria-label="Upload files" data-slot="document-picker" @change="picked" />
		</div>

		<WorkspaceSetupCard
			v-if="empty"
			class="flex-1"
			:step="UPLOAD"
			untitled
			:compact="compact"
			:art-size="compact ? 'sm' : undefined"
			:busy="uploading > 0 || activeCount > 0"
			:dropping="dropping"
			data-slot="document-upload-area"
			@act="picker?.click()"
		/>
		<div v-else class="relative">
			<!-- Read-only rows: what a person can do to a document is in the panel. -->
			<ul v-if="previewed.length" class="-mx-2 mb-2 space-y-1 max-sm:space-y-0" data-slot="document-list">
				<DocumentRow v-for="document in previewed" :key="document.id" :document="document" :editable="false" :retrying="false" @open="open(document)" />
				<li v-if="moreCount > 0">
					<button
						type="button"
						class="flex min-h-8 w-full items-center gap-2.5 rounded-4 px-2 text-left text-sm font-medium text-ink-gray-6 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 active:duration-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 motion-reduce:transition-none max-sm:text-base [@media(pointer:coarse)]:min-h-11"
						data-slot="sources-more"
						@click="browse"
					>
						<span class="flex w-5 shrink-0 items-center justify-center" aria-hidden="true"><span class="lucide-files size-4 text-ink-gray-5" /></span>
						<span class="flex-1 tabular-nums">+{{ count(moreCount) }} more</span>
						<span class="lucide-chevron-right size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
					</button>
				</li>
			</ul>
			<div class="flex gap-2">
				<!-- Beside the open Sources panel, the panel's own Upload is the one that shows. -->
				<Button
					v-if="editable"
					variant="outline"
					icon-left="lucide-upload"
					label="Upload"
					class="touch-target flex-1"
					:class="{ 'lg:hidden': sourcesOpen }"
					data-slot="sources-upload"
					@click="picker?.click()"
				/>
				<Button variant="outline" icon-right="lucide-chevron-right" :label="browseLabel" class="touch-target flex-1 tabular-nums" data-slot="sources-browse-all" @click="browse" />
			</div>
			<!-- Files dragged over the sections: over the list; the empty card says so itself. -->
			<div
				v-if="dropping"
				class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-4 border border-dashed border-outline-gray-4 bg-surface-gray-2 px-3 text-sm font-medium text-ink-gray-8"
				data-slot="document-drop"
				aria-hidden="true"
			>
				<span class="lucide-upload size-4 shrink-0" />Drop to upload
			</div>
		</div>
	</section>
</template>
