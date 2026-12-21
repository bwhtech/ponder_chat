import { computed, ref, type Ref } from "vue";
import { uploadDocument, type WorkspaceDocument } from "./documents";

export type UploadItemStatus = "pending" | "uploading" | "failed";

/** One file waiting to upload, uploading now, or refused by the server. */
export type UploadQueueItem = {
	id: string;
	name: string;
	size: number;
	mediaType: string;
	status: UploadItemStatus;
	error: string | null;
};

type QueuedJob = {
	id: string;
	file: File;
	documents: () => readonly WorkspaceDocument[];
	changed: (documents: WorkspaceDocument[]) => void;
	onError: (message: string) => void;
	done: () => void;
};

type WorkspaceQueue = {
	items: Ref<UploadQueueItem[]>;
	jobs: QueuedJob[];
	draining: boolean;
};

const queues = new Map<string, WorkspaceQueue>();
let nextId = 0;

function queueFor(workspaceId: string): WorkspaceQueue {
	let queue = queues.get(workspaceId);
	if (!queue) {
		queue = { items: ref<UploadQueueItem[]>([]), jobs: [], draining: false };
		queues.set(workspaceId, queue);
	}
	return queue;
}

/** Reactive upload queue for a workspace, shared between the page and the Sources side panel. */
export function workspaceUploadQueue(workspaceId: () => string) {
	const items = computed(() => (workspaceId() ? queueFor(workspaceId()).items.value : []));
	const activeCount = computed(() => items.value.filter((item) => item.status === "pending" || item.status === "uploading").length);
	return {
		items,
		activeCount,
		dismiss: (id: string) => dismissUploadItem(workspaceId(), id),
	};
}

/** Removes one failed upload entry from a workspace's queue. */
export function dismissUploadItem(workspaceId: string, itemId: string) {
	const queue = queues.get(workspaceId);
	if (!queue) return;
	queue.items.value = queue.items.value.filter((item) => item.id !== itemId);
}

/** Clears a workspace's queue (used when leaving or resetting tests). */
export function clearWorkspaceUploads(workspaceId: string) {
	queues.delete(workspaceId);
}

export type DocumentUploadOptions = {
	/** Called immediately when multiple files are queued together, e.g. to open the Sources side panel. */
	onMultiUpload?: () => void;
};

/**
 * Uploads documents to a workspace, one at a time and in order (concurrency 1; ready to widen later).
 * Every picked or dropped file enters the workspace's reactive queue as `pending` right away,
 * moves to `uploading` while in flight, leaves the queue when added to `documents` via `changed`,
 * or stays as `failed` with the server's reason (also collected in `errors`).
 */
export function useDocumentUpload(
	workspaceId: () => string,
	documents: () => readonly WorkspaceDocument[],
	changed: (documents: WorkspaceDocument[]) => void,
	options: DocumentUploadOptions = {},
) {
	const uploading = ref(0);
	const errors = ref<string[]>([]);

	async function upload(files: File[]) {
		if (!files.length) return;
		const id = workspaceId();
		const queue = queueFor(id);
		errors.value = [];
		// Clear older refused entries when starting a fresh upload batch.
		queue.items.value = queue.items.value.filter((item) => item.status !== "failed");

		const addedItems: UploadQueueItem[] = [];
		const batchDone: Promise<void>[] = [];
		for (const file of files) {
			const itemId = `upload-${++nextId}`;
			addedItems.push({ id: itemId, name: file.name, size: file.size, mediaType: file.type, status: "pending", error: null });
			let resolveDone = () => {};
			batchDone.push(
				new Promise<void>((resolve) => {
					resolveDone = () => {
						uploading.value = Math.max(0, uploading.value - 1);
						resolve();
					};
				}),
			);
			queue.jobs.push({
				id: itemId,
				file,
				documents,
				changed,
				onError: (message) => (errors.value = [...errors.value, message]),
				done: resolveDone,
			});
		}
		queue.items.value = [...queue.items.value, ...addedItems];
		uploading.value += files.length;

		if (files.length > 1) options.onMultiUpload?.();
		void drainQueue(id, queue);

		await Promise.all(batchDone);
	}

	return { uploading, errors, upload };
}

/** A file picker's files, with the picker emptied, so the same file can be picked again. */
export function pickedFiles(event: Event) {
	const input = event.target as HTMLInputElement;
	const files = Array.from(input.files ?? []);
	input.value = "";
	return files;
}

async function drainQueue(workspaceId: string, queue: WorkspaceQueue) {
	if (queue.draining) return;
	queue.draining = true;
	try {
		while (queue.jobs.length) {
			const job = queue.jobs.shift()!;
			updateItem(queue, job.id, { status: "uploading" });
			try {
				const document = await uploadDocument(workspaceId, job.file);
				removeItem(queue, job.id);
				job.changed([...job.documents(), document]);
			} catch (error) {
				const message = (error as Error).message;
				updateItem(queue, job.id, { status: "failed", error: message });
				job.onError(message);
			} finally {
				job.done();
			}
		}
	} finally {
		queue.draining = false;
	}
}

function updateItem(queue: WorkspaceQueue, id: string, patch: Partial<UploadQueueItem>) {
	queue.items.value = queue.items.value.map((item) => (item.id === id ? { ...item, ...patch } : item));
}

function removeItem(queue: WorkspaceQueue, id: string) {
	queue.items.value = queue.items.value.filter((item) => item.id !== id);
}
