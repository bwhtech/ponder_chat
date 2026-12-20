<script setup lang="ts">
import { Button } from "frappe-ui";
import { useFileViewer } from "frappe-ui-ai-elements";
import { closeDocumentDetails, closeFile, viewDocumentDetails } from "../side-panel/panel";
import { ref } from "vue";
import { dialog } from "../dialogs";
import { toast } from "../toasts";
import DocumentRow from "./DocumentRow.vue";
import { deleteDocument, documentFile, DOCUMENT_TYPES, retryDocument, type WorkspaceDocument } from "./documents";
import type { DocumentsHandle } from "./handles";
import { setupStep } from "./onboarding";
import { pickedFiles, useDocumentUpload } from "./upload";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * The workspace's documents, on its page, in the section "Sources" (the files are one kind of
 * source; each one is still a document). Everyone who
 * can ask sees each document's name, and its status while it is not Ready, and opens its file
 * by the name. People who can edit also see its size and why it failed, upload (the "Upload
 * files" card while there are none, as on the setup, then Upload by the heading, or files dropped on the
 * workspace's sections: WorkspaceAbout.vue calls `upload` and sets `dropping`), delete, open its Details (its
 * status and indexing log, in the side panel) and "Try again" a document that failed. The file picker offers only the types
 * the server reads; a file it refuses gets the server's reason. The page polls while one is
 * Indexing (WorkspacePage.vue); `changed` hands it the new list after each change here.
 */
/** `compact`: the empty card is a row, in a one-column page (WorkspaceAbout.vue). */
const props = defineProps<{ workspaceId: string; documents: WorkspaceDocument[]; editable: boolean; dropping: boolean; compact?: boolean; wide?: boolean }>();
const emit = defineEmits<{ changed: [documents: WorkspaceDocument[]] }>();

const picker = ref<HTMLInputElement>();
const { uploading, errors, upload } = useDocumentUpload(
	() => props.workspaceId,
	current,
	(documents) => emit("changed", documents),
);
const picked = (event: Event) => void upload(pickedFiles(event));
const retrying = ref(new Set<string>());
const viewFile = useFileViewer();
const UPLOAD = setupStep("documents");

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
	<section class="flex flex-col gap-3" aria-labelledby="workspace-documents-heading" data-slot="workspace-documents">
		<div class="flex h-7 items-center justify-between">
			<h2 id="workspace-documents-heading" class="text-base-semibold text-ink-gray-9">Sources</h2>
			<template v-if="editable">
				<Button
					v-if="documents.length"
					variant="ghost"
					icon-left="lucide-upload"
					label="Upload"
					class="touch-target"
					:class="{ '-mr-2': wide || compact }"
					:loading="uploading > 0"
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
				:busy="uploading > 0"
				:dropping="dropping"
				data-slot="document-upload-area"
				@act="picker?.click()"
			/>
			<!-- Pulled out by the rows' padding, so the hover background reaches past the text, as in the chats. -->
			<ul v-else class="-mx-2 space-y-1" data-slot="document-list">
				<DocumentRow
					v-for="document in documents"
					:key="document.id"
					:document="document"
					:editable="editable"
					:retrying="retrying.has(document.id)"
					@open="open(document)"
					@details="details(document, $event)"
					@retry="retry(document)"
					@delete="askDelete(document)"
				/>
			</ul>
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

		<ul v-if="errors.length" class="space-y-1" role="alert" data-slot="document-upload-errors">
			<li v-for="error in errors" :key="error" class="break-words text-p-sm text-ink-red-6">{{ error }}</li>
		</ul>
	</section>
</template>
