<script setup lang="ts">
import { Button } from "frappe-ui";
import { useFileViewer } from "frappe-ui-ai-elements";
import { closeDocumentDetails, closeFile, panelItem, viewDocumentDetails } from "../side-panel/panel";
import { computed, onBeforeUnmount, ref } from "vue";
import { dialog } from "../dialogs";
import { phone } from "../phone";
import { toast } from "../toasts";
import DocumentRow from "./DocumentRow.vue";
import { deleteDocument, documentFile, DOCUMENT_TYPES, fileSize, retryDocument, sortDocumentsForDisplay, type WorkspaceDocument } from "./documents";
import type { DocumentsHandle } from "./handles";
import { setupStep } from "./onboarding";
import { dismissFailedUploads, pickedFiles, useDocumentUpload, workspaceUploadQueue } from "./upload";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/** Maximum sources shown inline before progressive disclosure opens the Sources side panel. */
const PREVIEW_LIMIT = 5;
/** On a phone, three, as Your chats. */
const PHONE_PREVIEW_LIMIT = 3;

/**
 * The workspace's documents, on its page, in the section "Sources" (the files are one kind of
 * source; each one is still a document). Shows up to five sources inline (failed and indexing
 * first so active work is never hidden) and offers "View all N sources" to open the full
 * searchable list and live upload queue in the side panel. Everyone who can ask opens each file
 * by its name. People who can edit also see sizes, upload, delete, open Details and retry failed
 * documents.
 */
/** `compact`: the empty card is a row, in a one-column page (WorkspaceAbout.vue). */
/** `folded`: on a phone, one row in the page's "Set up" group (WorkspaceAbout.vue), whose heading is read, not shown. */
const props = defineProps<{ workspaceId: string; documents: WorkspaceDocument[]; editable: boolean; dropping: boolean; compact?: boolean; wide?: boolean; folded?: boolean }>();
const emit = defineEmits<{ changed: [documents: WorkspaceDocument[]]; browse: [from: HTMLElement | null] }>();

const picker = ref<HTMLInputElement>();
const browseButton = ref<HTMLButtonElement>();
const { activeCount } = workspaceUploadQueue(() => props.workspaceId);
const { uploading, errors, upload } = useDocumentUpload(
	() => props.workspaceId,
	current,
	(documents) => emit("changed", documents),
	{ onMultiUpload: () => emit("browse", browseButton.value ?? null) },
);
const picked = (event: Event) => void upload(pickedFiles(event));
// Coming back to the workspace does not show an old failure again.
onBeforeUnmount(() => dismissFailedUploads(props.workspaceId));
const retrying = ref(new Set<string>());
const viewFile = useFileViewer();
const UPLOAD = computed(() => setupStep("documents"));
/** The Sources panel is open: beside the page, its own Upload is the one that shows. */
const sourcesOpen = computed(() => panelItem.value?.type === "sources");

const sortedDocuments = computed(() => sortDocumentsForDisplay(props.documents));
const limit = computed(() => (phone.value ? PHONE_PREVIEW_LIMIT : PREVIEW_LIMIT));
const hasMore = computed(() => sortedDocuments.value.length > limit.value);
const visibleDocuments = computed(() => (hasMore.value ? sortedDocuments.value.slice(0, limit.value) : sortedDocuments.value));
const totalBytes = computed(() => props.documents.reduce((sum, doc) => sum + doc.size, 0));
const failedCount = computed(() => props.documents.filter((doc) => doc.status === "failed").length);
const readingCount = computed(() => props.documents.filter((doc) => doc.status === "reading").length);

defineExpose({ upload } satisfies DocumentsHandle);

function current() {
	return props.documents;
}

/** In the chat's side viewer (Shell.vue); a type it can't show opens in a new tab. */
function open(document: WorkspaceDocument) {
	const file = documentFile(props.workspaceId, document);
	if (!viewFile(file)) window.open(file.url, "_blank", "noopener");
}

/** In the side panel (DocumentDetails.vue), which follows the document in this list. */
function details(document: WorkspaceDocument, menu: HTMLElement | null) {
	const current = () => props.documents.find((other) => other.id === document.id);
	viewDocumentDetails({ workspaceId: props.workspaceId, document, current, onChanged: replace }, menu);
}

function replace(document: WorkspaceDocument) {
	emit(
		"changed",
		current().map((other) => (other.id === document.id ? document : other)),
	);
}

async function retry(document: WorkspaceDocument) {
	retrying.value = new Set([...retrying.value, document.id]);
	try {
		replace(await retryDocument(props.workspaceId, document.id));
	} catch (error) {
		toast.error((error as Error).message);
	} finally {
		retrying.value = new Set([...retrying.value].filter((id) => id !== document.id));
	}
}

function askDelete(document: WorkspaceDocument) {
	dialog.danger({
		title: "Delete this document?",
		message: `“${document.name}” will be deleted.`,
		onConfirm: async () => {
			await deleteDocument(props.workspaceId, document.id);
			closeFile(documentFile(props.workspaceId, document).url);
			closeDocumentDetails(document.id);
			emit(
				"changed",
				current().filter((other) => other.id !== document.id),
			);
			toast.success(`Deleted “${document.name}”`);
		},
	});
}
</script>

<template>
	<section class="flex flex-col gap-1 sm:gap-3" :class="{ 'max-sm:gap-0': folded }" aria-labelledby="workspace-documents-heading" data-slot="workspace-documents">
		<div class="flex h-7 items-center justify-between gap-2" :class="{ 'max-sm:sr-only': folded }">
			<div class="flex min-w-0 items-center gap-1.5">
				<h2 id="workspace-documents-heading" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Sources</h2>
				<span v-if="hasMore && failedCount > 0" class="rounded-full bg-surface-red-2 px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink-red-7" data-slot="sources-failed-count"
					>{{ failedCount }} failed</span
				>
				<span
					v-if="hasMore && readingCount > 0"
					class="rounded-full bg-surface-amber-2 px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink-amber-8 dark:text-ink-amber-7"
					data-slot="sources-reading-count"
					>{{ readingCount }} indexing</span
				>
			</div>
			<template v-if="editable">
				<Button
					v-if="documents.length"
					variant="ghost"
					:icon-left="phone ? undefined : 'lucide-upload'"
					:icon="phone ? 'lucide-upload' : undefined"
					:label="phone ? undefined : 'Upload'"
					aria-label="Upload"
					class="touch-target shrink-0 max-sm:!text-ink-gray-7"
					:class="{ '-mr-2': wide || compact, 'lg:hidden': sourcesOpen }"
					:loading="uploading > 0 || activeCount > 0"
					@click="picker?.click()"
				/>
				<input ref="picker" type="file" class="hidden" multiple :accept="DOCUMENT_TYPES" aria-label="Upload files" data-slot="document-picker" @change="picked" />
			</template>
		</div>

		<div class="relative flex flex-1 flex-col">
			<WorkspaceSetupCard
				v-if="!documents.length"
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
			<!-- Pulled out by the rows' padding, so the hover background reaches past the text, as in the chats. -->
			<template v-else>
				<ul class="-mx-2 space-y-1 max-sm:space-y-0" data-slot="document-list">
					<DocumentRow
						v-for="document in visibleDocuments"
						:key="document.id"
						:document="document"
						:editable="editable"
						:retrying="retrying.has(document.id)"
						:previewed="hasMore"
						@open="open(document)"
						@details="details(document, $event)"
						@retry="retry(document)"
						@delete="askDelete(document)"
					/>
				</ul>
				<button
					v-if="hasMore || activeCount > 0"
					ref="browseButton"
					type="button"
					class="mt-2 max-sm:mt-0 flex w-full items-center justify-between gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 px-3 py-2 text-left text-xs font-medium text-ink-gray-8 active:duration-0 max-sm:-mx-2 max-sm:w-[calc(100%+1rem)] max-sm:min-h-11 max-sm:!mt-0 max-sm:border-0 max-sm:bg-transparent max-sm:pl-[38px] max-sm:pr-1 max-sm:text-base max-sm:text-ink-gray-7 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 motion-reduce:transition-none"
					data-slot="sources-browse-all"
					@click="emit('browse', browseButton ?? null)"
				>
					<span class="truncate">{{ activeCount > 0 ? `View upload progress (${activeCount} remaining)` : `View all ${documents.length} sources` }}</span>
					<span class="flex shrink-0 items-center gap-1 font-normal tabular-nums text-ink-gray-6">
						<span v-if="editable && !activeCount" class="max-sm:hidden">{{ fileSize(totalBytes) }}</span>
						<span class="lucide-chevron-right size-3.5 max-sm:size-4" aria-hidden="true" />
					</span>
				</button>
			</template>
			<!-- Files dragged over the sections: over the list, in the middle; the card says so itself. -->
			<div
				v-if="dropping && documents.length"
				class="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-4 border border-outline-gray-3 bg-surface-gray-2 px-3 text-base text-ink-gray-8"
				data-slot="document-drop"
				aria-hidden="true"
			>
				<span class="lucide-upload size-4 shrink-0" aria-hidden="true" />Drop to upload
			</div>
		</div>

		<div v-if="errors.length" class="flex items-start justify-between gap-2" role="alert">
			<ul class="min-w-0 space-y-1" data-slot="document-upload-errors">
				<li v-for="error in errors" :key="error" class="break-words text-p-sm text-ink-red-6">{{ error }}</li>
			</ul>
			<Button variant="ghost" size="sm" icon="lucide-x" aria-label="Dismiss upload errors" class="touch-target -mr-1 -mt-1 shrink-0" @click="dismissFailedUploads(workspaceId)" />
		</div>
	</section>
</template>
