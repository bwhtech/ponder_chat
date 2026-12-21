<script setup lang="ts">
import { Button, Dropdown } from "frappe-ui";
import { onMounted, ref } from "vue";
import { fromNow } from "../dates";
import { dialog } from "../dialogs";
import EmptyState from "../EmptyState.vue";
import { plural } from "../numbers";
import { useThreads } from "../threads";
import { toast } from "../toasts";
import { deleteForGood, emptyTrash, fetchTrash, type TrashedThread } from "../trash";
import PanelBody from "./PanelBody.vue";
import PanelHeader from "./PanelHeader.vue";
import { TRASH_INTRO } from "./state";
import TrashRowsSkeleton from "./TrashRowsSkeleton.vue";

/** Settings, Trash: the chats moved to the trash, each restored or deleted for good, and Empty trash for all of them. */
const { restore } = useThreads();
const trashed = ref<TrashedThread[]>();
/** The last load failed. Its error replaces the list, with Try again. */
const loadError = ref("");
/** The chats being restored now: each shows its own spinner. */
const restoring = ref(new Set<string>());

onMounted(load);

async function load() {
	loadError.value = "";
	try {
		trashed.value = await fetchTrash();
	} catch (error) {
		loadError.value = error instanceof Error ? error.message : String(error);
	}
}

const leave = (thread: TrashedThread) => (trashed.value = trashed.value?.filter((each) => each.id !== thread.id));

async function bringBack(thread: TrashedThread) {
	restoring.value.add(thread.id);
	try {
		await restore(thread.id);
		leave(thread);
		toast.success(`Restored “${thread.title}”`);
	} catch (error) {
		toast.error(error instanceof Error ? error.message : String(error));
	} finally {
		restoring.value.delete(thread.id);
	}
}

function menu(thread: TrashedThread) {
	return [{ label: "Delete for good", icon: "lucide-trash-2", theme: "red" as const, onClick: () => askDelete(thread) }];
}

function askDelete(thread: TrashedThread) {
	dialog.danger({
		title: "Delete this chat for good?",
		message: `“${thread.title}” and its messages will be deleted. This can't be undone.`,
		onConfirm: async () => {
			await deleteForGood(thread.id);
			leave(thread);
		},
	});
}

function askEmpty() {
	dialog.danger({
		title: "Empty the trash?",
		message: `${plural(trashed.value?.length ?? 0, "chat")} in the trash will be deleted for good. This can't be undone.`,
		confirmLabel: "Empty trash",
		onConfirm: async () => {
			await emptyTrash();
			await load();
		},
	});
}
</script>

<template>
	<PanelHeader title="Trash" :description="TRASH_INTRO">
		<template v-if="trashed?.length && !loadError" #actions>
			<Button label="Empty trash" class="touch-target" @click="askEmpty" />
		</template>
	</PanelHeader>
	<PanelBody>
		<div data-slot="trash-view" class="pt-5">
			<EmptyState v-if="loadError" icon="lucide-circle-alert" title="Your trash could not load" :body="loadError" alert>
				<Button label="Try again" @click="load" />
			</EmptyState>
			<TrashRowsSkeleton v-else-if="!trashed" />
			<ul v-else-if="trashed.length" class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2">
				<li v-for="thread in trashed" :key="thread.id" class="flex items-center gap-3 px-3 py-2.5">
					<div class="min-w-0 flex-1 space-y-1">
						<p class="truncate text-p-base text-ink-gray-8">{{ thread.title }}</p>
						<p class="text-sm text-ink-gray-6">Deleted for good {{ fromNow(thread.deletesAt) }}</p>
					</div>
					<Button variant="ghost" class="touch-target" label="Restore" :loading="restoring.has(thread.id)" @click="bringBack(thread)" />
					<Dropdown :options="menu(thread)" align="end">
						<template #trigger>
							<Button variant="ghost" class="touch-target" icon="lucide-ellipsis" :aria-label="`Actions for ${thread.title}`" />
						</template>
					</Dropdown>
				</li>
			</ul>
			<EmptyState v-else icon="lucide-trash-2" title="The trash is empty" body="Chats you move to the trash stay here for 30 days, then they are deleted for good." />
		</div>
	</PanelBody>
</template>
