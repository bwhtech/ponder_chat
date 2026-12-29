<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import IconPicker from "./icons/IconPicker.vue";
import { Button, Dropdown, Skeleton } from "frappe-ui";
import { computed, onBeforeUnmount, ref } from "vue";
import { accessIcon, canEdit, canShare, type WorkspaceDetail, type WorkspaceSummary } from "./store";
import type { TitleHandle } from "./handles";
import WorkspacePeopleMenu from "./WorkspacePeopleMenu.vue";
import WorkspaceTitle from "./WorkspaceTitle.vue";

/**
 * The workspace page's title row: its editable icon and name, the overlapping avatar group
 * showing who has access (opening a Popover/BottomSheet to inspect or share). Each action is in
 * one place: a click on the title renames it and one on the icon changes it. On a phone neither
 * is a button, so a ⋯ menu has the two. Delete is in the sidebar row's menu (WorkspaceRows.vue).
 */
const props = defineProps<{ workspace: Omit<WorkspaceSummary, "pinned">; detail?: WorkspaceDetail; ready: boolean }>();
const emit = defineEmits<{ rename: [name: string]; icon: [icon: string | null]; share: [] }>();

const wideScreen = matchMedia("(min-width: 640px)");
const wide = ref(wideScreen.matches);
const onWidth = () => (wide.value = wideScreen.matches);
wideScreen.addEventListener("change", onWidth);
onBeforeUnmount(() => wideScreen.removeEventListener("change", onWidth));

const title = ref<TitleHandle>();
const picker = ref<{ show: () => void }>();
const shares = computed(() => canShare(props.workspace));
const edits = computed(() => canEdit(props.workspace));
const menu = [
	{ label: "Rename", icon: "lucide-pencil", onClick: renameAfterMenu },
	{ label: "Change icon", icon: "lucide-smile", onClick: () => setTimeout(() => picker.value?.show()) },
];

let renameOnFocus = false;
function renameAfterMenu() {
	renameOnFocus = true;
	setTimeout(() => (renameOnFocus = false), 1000);
}

function onMenuFocus() {
	if (!renameOnFocus) return;
	renameOnFocus = false;
	void title.value?.start();
}
</script>

<template>
	<IconPicker
		v-if="edits"
		ref="picker"
		:phone="!wide"
		label="Change workspace icon"
		:disabled="!ready"
		:value="workspace.icon"
		:fallback="accessIcon(workspace)"
		@pick="emit('icon', $event)"
	/>
	<span
		v-else
		class="flex size-7 shrink-0 items-center justify-center rounded-4 bg-surface-gray-2 text-ink-gray-7 max-sm:size-5 max-sm:bg-transparent [@media(pointer:coarse)]:bg-transparent"
		:class="{ 'max-sm:hidden': !workspace.icon }"
		aria-hidden="true"
	>
		<WorkspaceIcon :name="workspace.icon" :fallback="accessIcon(workspace)" class="size-4" />
	</span>
	<WorkspaceTitle ref="title" :name="workspace.name" :editable="ready && edits" :tap-to-rename="wide" @rename="emit('rename', $event)" />
	<div class="flex shrink-0 items-center gap-1">
		<WorkspacePeopleMenu v-if="detail" :detail="detail" :phone="!wide" :disabled="!ready" @share="emit('share')" />
		<Skeleton v-else-if="shares" class="h-7 w-14 rounded-full max-sm:h-6 max-sm:w-9" />
		<Dropdown v-if="edits && !wide" :options="menu" align="end">
			<Button
				variant="ghost"
				icon="lucide-ellipsis"
				aria-label="Workspace actions"
				class="[@media(pointer:coarse)]:relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-x-1 [@media(pointer:coarse)]:after:-inset-y-2 [@media(pointer:coarse)]:after:content-['']"
				:disabled="!ready"
				@focus="onMenuFocus"
			/>
		</Dropdown>
	</div>
</template>
