<script setup lang="ts">
import { Button, Checkbox } from "frappe-ui";
import { useFileViewer } from "frappe-ui-ai-elements";
import { computed, ref, watch } from "vue";
import { dialog } from "../dialogs";
import { count } from "../numbers";
import { closeDocumentDetails, closeDocumentPages, closeFile, viewDocumentDetails, viewDocumentPages, type WorkspaceSourcesRequest } from "../side-panel/panel";
import { toast } from "../toasts";
import DocumentRow from "./DocumentRow.vue";
import { ACCEPTED_DOCUMENTS, deleteDocument, documentFile, documentPagesRequest, fileSize, retryDocument, sortDocumentsForDisplay, type WorkspaceDocument } from "./documents";
import { useFileDrop } from "./file-drop";
import { dismissFailedUploads, pickedFiles, workspaceUploadQueue } from "./upload";

/**
 * All Sources of a workspace in the side panel (SidePanel.vue): shows live multi-file upload
 * progress (Uploading… and Pending rows at the top as soon as files are chosen), failed uploads
 * with their reason, search, status filters, drag-and-drop upload, and every document row.
 * Select turns the rows into checkboxes, to delete several documents at once.
 */
const props = defineProps<{ request: WorkspaceSourcesRequest }>();

type FilterKind = "all" | "uploading" | "attention";
const query = ref("");
const filter = ref<FilterKind>("all");
const picker = ref<HTMLInputElement>();
const retrying = ref(new Set<string>());
const viewFile = useFileViewer();

const documents = computed(() => props.request.documents());
const { items: queue, activeCount, dismiss } = workspaceUploadQueue(() => props.request.workspaceId);

const uploadingCount = computed(() => queue.value.filter((item) => item.status === "uploading").length);
const pendingCount = computed(() => queue.value.filter((item) => item.status === "pending").length);
const failedUploads = computed(() => queue.value.filter((item) => item.status === "failed"));
const failedUploadCount = computed(() => failedUploads.value.length);
const attentionDocsCount = computed(() => documents.value.filter((doc) => doc.status !== "ready").length);
const attentionCount = computed(() => attentionDocsCount.value + failedUploadCount.value);
const showFilterTabs = computed(() => activeCount.value > 0 || attentionCount.value > 0);

// A filter whose tab is gone would leave an empty list with no way back.
watch(
	() => (filter.value === "uploading" && !activeCount.value) || (filter.value === "attention" && !attentionCount.value),
	(gone) => gone && (filter.value = "all"),
);

const normalizedQuery = computed(() => query.value.trim().toLowerCase());
const matchesQuery = (name: string) => !normalizedQuery.value || name.toLowerCase().includes(normalizedQuery.value);

const visibleQueue = computed(() =>
	queue.value.filter((item) => {
		if (!matchesQuery(item.name)) return false;
		if (filter.value === "uploading") return item.status === "uploading" || item.status === "pending";
		if (filter.value === "attention") return item.status === "failed";
		return true;
	}),
);

const visibleDocuments = computed(() => {
	if (filter.value === "uploading") return [];
	return sortDocumentsForDisplay(documents.value).filter((doc) => {
		if (!matchesQuery(doc.name)) return false;
		if (filter.value === "attention") return doc.status !== "ready";
		return true;
	});
});

const totalCount = computed(() => documents.value.length + queue.value.length);
const selecting = ref(false);
const selectedIds = ref(new Set<string>());
/** Only what is still here: a document someone else deleted meanwhile leaves the selection. */
const selected = computed(() => documents.value.filter((doc) => selectedIds.value.has(doc.id)));
const allSelected = computed(() => visibleDocuments.value.length > 0 && visibleDocuments.value.every((doc) => selectedIds.value.has(doc.id)));

function toggle(id: string) {
	const next = new Set(selectedIds.value);
	if (!next.delete(id)) next.add(id);
	selectedIds.value = next;
}

/** Selects every document in view, or none of them: a search or a filter leaves the others as they are. */
function toggleAll(on: boolean) {
	const next = new Set(selectedIds.value);
	for (const { id } of visibleDocuments.value) {
		if (on) next.add(id);
		else next.delete(id);
	}
	selectedIds.value = next;
}

/** Ends selecting. False when there was nothing to end, so Escape can close the panel instead (SidePanel.vue). */
function stopSelecting() {
	const was = selecting.value;
	selecting.value = false;
	selectedIds.value = new Set();
	return was;
}
watch(
	() => props.request.editable && documents.value.length > 0,
	(selectable) => !selectable && stopSelecting(),
);

const totalBytes = computed(() => documents.value.reduce((sum, doc) => sum + doc.size, 0));

const drop = useFileDrop(
	() => props.request.editable,
	(files) => void props.request.onUpload(files),
);

const picked = (event: Event) => void props.request.onUpload(pickedFiles(event));
/** Only the failed files: the others left the queue when they were added. */
const retryFailedUploads = () => void props.request.onUpload(failedUploads.value.map((item) => item.file));
defineExpose({ pick: () => picker.value?.click(), stopSelecting });

function open(document: WorkspaceDocument) {
	const rendered = documentPagesRequest(props.request.workspaceId, document);
	if (rendered) return void viewDocumentPages(rendered);
	const file = documentFile(props.request.workspaceId, document);
	if (!viewFile(file)) window.open(file.url, "_blank", "noopener");
}

function details(document: WorkspaceDocument, menu: HTMLElement | null) {
	const current = () => props.request.documents().find((other) => other.id === document.id);
	viewDocumentDetails({ workspaceId: props.request.workspaceId, document, current, onChanged: replace }, menu);
}

function replace(document: WorkspaceDocument) {
	props.request.onChanged(documents.value.map((other) => (other.id === document.id ? document : other)));
}

async function retry(document: WorkspaceDocument) {
	retrying.value = new Set([...retrying.value, document.id]);
	try {
		replace(await retryDocument(props.request.workspaceId, document.id));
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
			await remove(document);
			toast.success(`Deleted “${document.name}”`);
		},
	});
}

async function remove(document: WorkspaceDocument) {
	await deleteDocument(props.request.workspaceId, document.id);
	closeFile(documentFile(props.request.workspaceId, document).url);
	closeDocumentPages(document.id);
	closeDocumentDetails(document.id);
	props.request.onChanged(documents.value.filter((other) => other.id !== document.id));
}

const NAMES_SHOWN = 3;

/** Names the first few: a search may hide some of what is selected. */
function askDeleteSelected() {
	const chosen = selected.value;
	const [only] = chosen;
	if (!only) return;
	if (chosen.length === 1) return askDelete(only);
	const names = chosen.slice(0, NAMES_SHOWN).map((doc) => `“${doc.name}”`);
	const more = chosen.length - names.length;
	const list = more ? `${names.join(", ")} and ${count(more)} more` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
	dialog.danger({
		title: `Delete ${count(chosen.length)} documents?`,
		message: `${list} will be deleted.`,
		onConfirm: () => removeAll(chosen),
	});
}

/** One at a time, as uploads go. What could not be deleted stays selected, to try again. */
async function removeAll(chosen: WorkspaceDocument[]) {
	let deleted = 0;
	let failure = "";
	for (const document of chosen) {
		try {
			await remove(document);
			deleted++;
		} catch (error) {
			failure = (error as Error).message;
		}
	}
	const failed = chosen.length - deleted;
	if (failed) return void toast.error(`${count(failed)} of ${count(chosen.length)} documents could not be deleted. ${failure}`);
	stopSelecting();
	toast.success(`Deleted ${count(deleted)} documents`);
}
</script>

<template>
	<div class="relative flex min-h-full flex-col" data-slot="sources-panel" v-on="drop.listeners">
		<input
			v-if="request.editable"
			ref="picker"
			type="file"
			class="hidden"
			multiple
			:accept="ACCEPTED_DOCUMENTS"
			aria-label="Upload files"
			data-slot="sources-panel-picker"
			@change="picked"
		/>

		<div class="sticky top-0 z-10 space-y-2.5 border-b border-outline-gray-1 bg-surface-base px-4 py-3 sm:px-5">
			<div class="relative">
				<span class="lucide-search pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-gray-5" aria-hidden="true" />
				<input
					v-model="query"
					type="search"
					class="h-8 w-full rounded-4 border border-outline-gray-2 bg-surface-gray-1 pl-8 pr-3 text-sm text-ink-gray-9 transition-colors focus:border-outline-gray-4 focus:bg-surface-base focus:outline-none"
					placeholder="Search sources…"
					aria-label="Search sources"
					data-slot="sources-search"
				/>
			</div>

			<div v-if="showFilterTabs" class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter sources">
				<button
					type="button"
					class="rounded-4 px-2 py-1 text-xs font-medium transition-colors"
					:class="filter === 'all' ? 'bg-surface-gray-3 text-ink-gray-9' : 'text-ink-gray-6 can-hover:hover:bg-surface-gray-2'"
					:aria-pressed="filter === 'all'"
					data-slot="sources-filter-all"
					@click="filter = 'all'"
				>
					All ({{ totalCount }})
				</button>
				<button
					v-if="activeCount > 0"
					type="button"
					class="rounded-4 px-2 py-1 text-xs font-medium transition-colors"
					:class="filter === 'uploading' ? 'bg-surface-gray-3 text-ink-gray-9' : 'text-ink-gray-6 can-hover:hover:bg-surface-gray-2'"
					:aria-pressed="filter === 'uploading'"
					data-slot="sources-filter-uploading"
					@click="filter = 'uploading'"
				>
					Uploading ({{ activeCount }})
				</button>
				<button
					v-if="attentionCount > 0"
					type="button"
					class="rounded-4 px-2 py-1 text-xs font-medium transition-colors"
					:class="filter === 'attention' ? 'bg-surface-gray-3 text-ink-gray-9' : 'text-ink-gray-6 can-hover:hover:bg-surface-gray-2'"
					:aria-pressed="filter === 'attention'"
					data-slot="sources-filter-attention"
					@click="filter = 'attention'"
				>
					Needs attention ({{ attentionCount }})
				</button>
			</div>

			<div
				v-if="activeCount > 0"
				class="flex items-center gap-2 rounded-4 bg-surface-gray-1 px-2.5 py-2 text-xs text-ink-gray-7 ring-1 ring-inset ring-outline-gray-1"
				role="status"
				data-slot="upload-queue-summary"
			>
				<span class="lucide-loader-circle size-3.5 shrink-0 animate-spin text-ink-gray-6 motion-reduce:animate-none" aria-hidden="true" />
				<span class="min-w-0 flex-1 truncate tabular-nums">
					{{ uploadingCount > 0 ? `Uploading ${uploadingCount}` : "Preparing upload" }}{{ pendingCount > 0 ? ` · ${pendingCount} pending` : "" }}
				</span>
			</div>
			<div
				v-else-if="failedUploadCount > 0"
				class="flex items-center justify-between gap-2 rounded-4 bg-surface-gray-1 py-1 pl-2.5 pr-1 text-xs text-ink-red-6 ring-1 ring-inset ring-outline-gray-1"
				role="alert"
				data-slot="upload-failed-summary"
			>
				<span class="min-w-0 tabular-nums">{{ count(failedUploadCount) }} {{ failedUploadCount === 1 ? "file" : "files" }} could not be uploaded.</span>
				<div class="flex shrink-0 items-center gap-1 [@media(pointer:coarse)]:gap-4">
					<Button variant="ghost" size="sm" label="Dismiss" class="touch-target" @click="dismissFailedUploads(request.workspaceId)" />
					<Button variant="subtle" size="sm" label="Try again" class="touch-target" data-slot="upload-failed-retry" @click="retryFailedUploads" />
				</div>
			</div>

			<div v-if="documents.length" class="flex h-7 items-center gap-1 [@media(pointer:coarse)]:gap-4" data-slot="sources-selection">
				<Checkbox
					v-if="selecting"
					:model-value="allSelected"
					:indeterminate="selected.length > 0 && !allSelected"
					:disabled="!visibleDocuments.length"
					size="md"
					:label="selected.length ? `${count(selected.length)} selected` : 'Select all'"
					class="touch-target ml-0.5 min-w-0 tabular-nums"
					@update:model-value="toggleAll(Boolean($event))"
				/>
				<p v-else class="min-w-0 truncate text-xs tabular-nums text-ink-gray-6" data-slot="sources-total">
					{{ count(documents.length) }} {{ documents.length === 1 ? "source" : "sources" }}<template v-if="request.editable"> · {{ fileSize(totalBytes) }}</template>
				</p>
				<Button
					v-if="selecting"
					variant="ghost"
					theme="red"
					label="Delete"
					class="touch-target ml-auto shrink-0"
					:disabled="!selected.length"
					data-slot="sources-delete-selected"
					@click="askDeleteSelected"
				/>
				<!-- One button for both, so the keyboard's focus stays on it. -->
				<Button
					v-if="request.editable"
					variant="ghost"
					:label="selecting ? 'Cancel' : 'Select'"
					class="touch-target -mr-2 shrink-0"
					:class="{ 'ml-auto': !selecting }"
					data-slot="sources-select"
					@click="selecting ? stopSelecting() : (selecting = true)"
				/>
			</div>
		</div>

		<div class="flex-1 px-4 py-3 sm:px-5">
			<ul v-if="visibleQueue.length" class="-mx-2 mb-2 space-y-1" data-slot="upload-queue">
				<li
					v-for="item in visibleQueue"
					:key="item.id"
					class="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-4 px-2 py-1.5"
					:class="item.status === 'pending' ? 'opacity-70' : ''"
					data-slot="upload-queue-item"
					:data-upload-status="item.status"
					:aria-busy="item.status === 'uploading' || undefined"
				>
					<span class="flex w-5 items-center justify-center" aria-hidden="true">
						<span v-if="item.status === 'uploading'" class="lucide-loader-circle size-4 animate-spin text-ink-gray-7 motion-reduce:animate-none" />
						<span v-else-if="item.status === 'failed'" class="lucide-circle-alert size-4 text-ink-red-6" />
						<span v-else class="lucide-clock size-4 text-ink-gray-4" />
					</span>
					<div class="min-w-0">
						<p class="truncate text-sm font-medium text-ink-gray-8" :title="item.name">{{ item.name }}</p>
						<p class="text-xs tabular-nums" :class="item.status === 'failed' ? 'break-words text-ink-red-6' : 'truncate text-ink-gray-6'" data-slot="upload-queue-status">
							<template v-if="item.status === 'uploading'">{{ fileSize(item.size) }} · Uploading…</template>
							<template v-else-if="item.status === 'pending'">{{ fileSize(item.size) }} · Pending</template>
							<template v-else>{{ item.error || "Upload failed" }}</template>
						</p>
					</div>
					<Button
						v-if="item.status === 'failed'"
						variant="ghost"
						icon="lucide-x"
						:aria-label="`Dismiss “${item.name}”`"
						class="touch-target -mr-1 shrink-0"
						@click="dismiss(item.id)"
					/>
				</li>
			</ul>

			<ul v-if="visibleDocuments.length" class="-mx-2 space-y-1" data-slot="sources-panel-list">
				<DocumentRow
					v-for="document in visibleDocuments"
					:key="document.id"
					:document="document"
					:editable="request.editable"
					:retrying="retrying.has(document.id)"
					:selecting="selecting"
					:selected="selectedIds.has(document.id)"
					@select="toggle(document.id)"
					@open="open(document)"
					@details="details(document, $event)"
					@retry="retry(document)"
					@delete="askDelete(document)"
				/>
			</ul>

			<p v-if="!visibleQueue.length && !visibleDocuments.length" class="py-8 text-center text-sm text-ink-gray-6" data-slot="sources-panel-empty">
				{{ normalizedQuery ? `No sources match “${query.trim()}”.` : filter === "all" ? "No sources yet." : "No sources in this view." }}
			</p>
		</div>

		<div
			v-if="drop.active.value"
			class="pointer-events-none absolute inset-3 z-20 flex items-center justify-center gap-2 rounded-6 border border-dashed border-outline-gray-4 bg-surface-gray-2/95 px-4 text-sm font-medium text-ink-gray-8"
			data-slot="sources-panel-drop"
			aria-hidden="true"
		>
			<span class="lucide-upload size-4 shrink-0" aria-hidden="true" />Drop files to upload
		</div>
	</div>
</template>
