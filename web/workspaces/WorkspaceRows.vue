<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import { Button, Dropdown, SidebarItem, SidebarLabel } from "frappe-ui";
import { computed, nextTick, ref, TransitionGroup } from "vue";
import type { WorkspaceDashboardSidebarItem } from "../../shared/dashboards";
import { dashboardsFeature } from "../account";
import { dialog } from "../dialogs";
import { prefetchWorkspaceChats, useThreads } from "../threads";
import { toast } from "../toasts";
import {
	accessIcon,
	canDelete,
	deleteWorkspace,
	openDashboardKey,
	openWorkspace,
	pinWorkspace,
	prefetchWorkspace,
	sharedWith,
	workspaces,
	workspacesLoaded,
	type WorkspaceSummary,
} from "./store";
import { dashboardsUnfolded, unfoldDashboards } from "./tree";
import { hideIntro, introHidden } from "./intro";
import WorkspaceIntro from "./WorkspaceIntro.vue";
import WorkspaceRowsSkeleton from "./WorkspaceRowsSkeleton.vue";

/**
 * The sidebar's workspaces, above the chats (ChatsPanel.vue): the ones the person pinned
 * first, then the newest made first, each with the icon of its kind. Each row has a menu,
 * as a chat row has (ThreadList.vue), with Pin or Unpin, and Delete for who can delete it; a
 * pinned row moves to the top as a chat does when it is active again, and shows a pin after its
 * name. Delete is only here: the workspace's page has the actions on what is in it
 * (WorkspaceHeading.vue). Deleting the open workspace emits `openDeleted`. The + makes a new one.
 * With no workspace yet, a card says what one is for (WorkspaceIntro.vue), under its own
 * "Workspaces" title, so the section's label is not shown; once its × hides it, the label and
 * a "New workspace" row take its place. When the card leaves, it folds up, so what is under
 * it moves up with it, not at once. WorkspaceRowsPlaceholder.vue
 * draws the same rows while this chunk loads.
 *
 * Pointing at a row, focusing it or touching it fetches the workspace and the person's chats
 * in it ahead of the click, so its page shows at once, as a chat row does (ThreadList.vue).
 *
 * Where this server shows Dashboards, a workspace that has some lists them under its row,
 * indented, each opening full width (`selectDashboard`). They show until the person folds them
 * with the row's chevron, which this device remembers (tree.ts). A workspace with none has no
 * chevron and looks as it always did. `highlightDashboard` marks the open Dashboard's row.
 */
const props = defineProps<{ highlight: boolean; highlightDashboard?: boolean }>();
const emit = defineEmits<{ select: [slug: string]; selectDashboard: [workspaceSlug: string, dashboardSlug: string]; create: []; openDeleted: [] }>();
const { refresh: refreshThreads } = useThreads();

/** Delete sits apart, under a line, so a tap meant for Pin does not land on it. */
function menu(workspace: WorkspaceSummary) {
	const pin = workspace.pinned
		? { label: "Unpin", icon: "lucide-pin-off", onClick: () => void pinWorkspace(workspace.id, false) }
		: { label: "Pin", icon: "lucide-pin", onClick: () => void pinWorkspace(workspace.id, true) };
	return [
		{ group: "Workspace", hideLabel: true, options: [pin] },
		...(canDelete(workspace)
			? [{ group: "Danger", hideLabel: true, options: [{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: () => askDelete(workspace) }] }]
			: []),
	];
}

function askDelete(workspace: WorkspaceSummary) {
	dialog.danger({
		title: "Delete this workspace?",
		message: `“${workspace.name}”, its instructions and its sources will be deleted. Chats in it are kept.`,
		onConfirm: async () => {
			// Asked before the delete: the list has no such workspace after it.
			const open = workspace.id === openWorkspace.value?.id;
			await deleteWorkspace(workspace.id);
			void refreshThreads();
			toast.success(`Deleted “${workspace.name}”`);
			if (open) emit("openDeleted");
		},
	});
}

const intro = computed(() => !workspaces.value.length && !introHidden.value);

/**
 * The card folds up as it fades, and the label and row unfold at the same time, so what is
 * under them rises into place in one move, not down first and then up. Each folds in a grid
 * row (0fr ↔ 1fr) around a `min-h-0` child.
 */
const FOLD_MOTION = "grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong motion-reduce:transition-opacity [&>div]:overflow-hidden";
const FOLD = { leaveActiveClass: FOLD_MOTION, leaveFromClass: "grid-rows-[1fr]", leaveToClass: "grid-rows-[0fr] opacity-0" };
const UNFOLD = { enterActiveClass: FOLD_MOTION, enterFromClass: "grid-rows-[0fr] opacity-0", enterToClass: "grid-rows-[1fr]" };

const isOpen = (workspace: WorkspaceSummary) => props.highlight && workspace.id === openWorkspace.value?.id;

/** The workspace's Dashboards in the tree: none where this server shows none. */
const treeOf = (workspace: WorkspaceSummary) => (dashboardsFeature.value.enabled ? workspace.dashboards : []);
const isOpenDashboard = (workspace: WorkspaceSummary, dashboard: WorkspaceDashboardSidebarItem) =>
	Boolean(props.highlightDashboard) && workspace.id === openWorkspace.value?.id && (openDashboardKey.value === dashboard.slug || openDashboardKey.value === dashboard.id);

const FLIP_LIMIT = 20;
const LIST_TRANSITION = {
	tag: "div",
	leaveActiveClass: "absolute inset-x-0 transition-opacity duration-150 ease-out-strong motion-reduce:transition-none",
	leaveToClass: "opacity-0",
	enterActiveClass: "transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-none",
	enterFromClass: "-translate-y-1 opacity-0",
	moveClass: "transition-transform duration-200 ease-out-strong motion-reduce:transition-none",
};

const activeMenuId = ref<string | null>(null);
const openMenuId = ref<string | null>(null);
const isMenuMounted = (id: string) => activeMenuId.value === id || openMenuId.value === id;

function mountMenu(id: string, focusBack?: HTMLElement | null) {
	const wasMounted = isMenuMounted(id);
	activeMenuId.value = id;
	if (!wasMounted && focusBack) {
		const row = focusBack.closest('[data-slot="sidebar-item"]');
		void nextTick(() => row?.querySelector<HTMLButtonElement>('[data-slot="row-menu-trigger"]')?.focus());
	}
}

function openMenu(id: string) {
	activeMenuId.value = id;
	openMenuId.value = id;
}

function onMenuOpen(id: string, open: boolean) {
	if (open) {
		activeMenuId.value = id;
		openMenuId.value = id;
	} else if (openMenuId.value === id) {
		openMenuId.value = null;
	}
}

const TRIGGER_CLASS =
	"relative flex h-6 w-10 items-center justify-center rounded-4 text-ink-gray-5 opacity-0 transition-[color,opacity] duration-150 ease-out-strong after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:after:-inset-y-2.5 hover:text-ink-gray-8 focus-visible:opacity-100 active:text-ink-gray-9 aria-expanded:opacity-100 data-[state=open]:opacity-100 group-hover/sidebar-item:opacity-100 group-focus-within/sidebar-item:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100";

function prefetch(workspace: WorkspaceSummary) {
	mountMenu(workspace.id);
	prefetchWorkspace(workspace);
	prefetchWorkspaceChats(workspace.id);
}
</script>

<template>
	<section aria-label="Workspaces" class="space-y-0.5" data-slot="workspace-rows">
		<Transition v-bind="UNFOLD">
			<div v-if="!workspacesLoaded || !intro">
				<div class="min-h-0">
					<div class="flex h-7 items-center justify-between">
						<SidebarLabel class="[&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">Workspaces</SidebarLabel>
						<Button
							v-if="workspaces.length"
							variant="ghost"
							icon-left="lucide-plus"
							label="New"
							size="sm"
							aria-label="New workspace"
							title="New workspace"
							class="workspace-actions touch-target !text-ink-gray-6 hover:!text-ink-gray-8"
							@click="emit('create')"
						/>
					</div>
				</div>
			</div>
		</Transition>
		<WorkspaceRowsSkeleton v-if="!workspacesLoaded" />
		<Transition v-bind="FOLD">
			<div v-if="workspacesLoaded && intro">
				<div class="min-h-0">
					<div class="pb-1"><WorkspaceIntro @create="emit('create')" @hide="hideIntro" /></div>
				</div>
			</div>
		</Transition>
		<Transition v-bind="UNFOLD">
			<div v-if="workspacesLoaded && !workspaces.length && !intro">
				<div class="min-h-0">
					<SidebarItem class="!h-7 [@media(pointer:coarse)]:!h-11" label="New workspace" data-slot="workspace-new" @click="emit('create')">
						<template #prefix><span class="lucide-plus size-4 text-ink-gray-6" aria-hidden="true" /></template>
					</SidebarItem>
				</div>
			</div>
		</Transition>
		<!-- A new or newly pinned workspace slides in at the top; skip FLIP on large lists to avoid forced layout reads. -->
		<component
			:is="workspaces.length <= FLIP_LIMIT ? TransitionGroup : 'div'"
			v-if="workspacesLoaded && workspaces.length"
			v-bind="workspaces.length <= FLIP_LIMIT ? LIST_TRANSITION : undefined"
			class="relative space-y-0.5"
		>
			<div v-for="workspace in workspaces" :key="workspace.id" data-slot="workspace-tree-item">
				<SidebarItem
					class="!h-7 [@media(pointer:coarse)]:!h-11"
					:class="{ 'menu-over-title': !treeOf(workspace).length }"
					:label="workspace.name"
					:aria-label="workspace.pinned ? `${workspace.name}, pinned` : workspace.name"
					:active="isOpen(workspace)"
					:title="`${workspace.name} · ${sharedWith(workspace)}`"
					@click="emit('select', workspace.slug)"
					@pointerenter="prefetch(workspace)"
					@focusin="prefetch(workspace)"
					@touchstart.passive="prefetch(workspace)"
				>
					<template #prefix><WorkspaceIcon :name="workspace.icon" :fallback="accessIcon(workspace)" class="size-4 text-ink-gray-6" /></template>
					<!-- The name gives way before the pin, so the pin stays in view; the row's name says "pinned" for screen readers. -->
					<span class="flex min-w-0 flex-1 items-center" data-slot="row-title">
						<span class="truncate text-sm leading-tighter">{{ workspace.name }}</span>
						<span v-if="workspace.pinned" class="lucide-pin ml-1.5 size-3.5 shrink-0 text-ink-gray-5" aria-hidden="true" data-slot="workspace-pin" />
					</span>
					<template #suffix>
						<!-- Folds the workspace's Dashboards away, or shows them: only on a workspace that has some. -->
						<button
							v-if="treeOf(workspace).length"
							type="button"
							class="relative flex size-6 items-center justify-center rounded-4 text-ink-gray-5 transition-colors duration-150 ease-out-strong after:absolute after:-inset-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-2.5 hover:text-ink-gray-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 active:text-ink-gray-9 motion-reduce:transition-none"
							:aria-expanded="dashboardsUnfolded(workspace.id)"
							:aria-controls="`workspace-dashboards-${workspace.id}`"
							:aria-label="dashboardsUnfolded(workspace.id) ? `Hide dashboards of “${workspace.name}”` : `Show dashboards of “${workspace.name}”`"
							data-slot="workspace-tree-toggle"
							@click="unfoldDashboards(workspace.id, !dashboardsUnfolded(workspace.id))"
						>
							<span
								class="lucide-chevron-right size-3.5 transition-transform duration-150 ease-out-strong motion-reduce:transition-none"
								:class="{ 'rotate-90': dashboardsUnfolded(workspace.id) }"
								aria-hidden="true"
							/>
						</button>
						<Dropdown v-if="isMenuMounted(workspace.id)" :open="openMenuId === workspace.id" :options="menu(workspace)" align="end" @update:open="onMenuOpen(workspace.id, $event)">
							<template #trigger>
								<button type="button" data-slot="row-menu-trigger" :class="[TRIGGER_CLASS, { 'opacity-100': isOpen(workspace) }]" :aria-label="`Actions for “${workspace.name}”`">
									<span class="lucide-ellipsis size-4" aria-hidden="true" />
								</button>
							</template>
						</Dropdown>
						<button
							v-else
							type="button"
							data-slot="row-menu-trigger"
							aria-haspopup="menu"
							aria-expanded="false"
							:class="[TRIGGER_CLASS, { 'opacity-100': isOpen(workspace) }]"
							:aria-label="`Actions for “${workspace.name}”`"
							@pointerenter="mountMenu(workspace.id)"
							@focus="mountMenu(workspace.id, $event.currentTarget as HTMLElement)"
							@click.stop="openMenu(workspace.id)"
						>
							<span class="lucide-ellipsis size-4" aria-hidden="true" />
						</button>
					</template>
				</SidebarItem>
				<!-- The Dashboards fold up and down in a grid row (0fr ↔ 1fr); folded, they take no focus. -->
				<div
					v-if="treeOf(workspace).length"
					:id="`workspace-dashboards-${workspace.id}`"
					class="grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong motion-reduce:transition-none"
					:class="dashboardsUnfolded(workspace.id) ? 'grid-rows-[1fr]' : 'grid-rows-[0fr] opacity-0'"
					role="group"
					:aria-label="`Dashboards of “${workspace.name}”`"
					:inert="!dashboardsUnfolded(workspace.id) || undefined"
					data-slot="workspace-tree"
				>
					<!-- Let the last row's shadow paint past the fold without adding space between workspaces. -->
					<div class="-mx-1.5 -mb-1.5 min-h-0 overflow-hidden px-1.5 pb-1.5">
						<div class="relative space-y-0.5 pt-0.5 before:absolute before:inset-y-1 before:start-4 before:border-s before:border-outline-gray-2">
							<SidebarItem
								v-for="dashboard in treeOf(workspace)"
								:key="dashboard.id"
								class="ms-6 !h-7 [@media(pointer:coarse)]:!h-11"
								:label="dashboard.title"
								:active="isOpenDashboard(workspace, dashboard)"
								:title="dashboard.title"
								data-slot="workspace-tree-dashboard"
								@click="emit('selectDashboard', workspace.slug, dashboard.slug)"
							>
								<template #prefix><WorkspaceIcon :name="dashboard.icon" fallback="lucide-layout-dashboard" class="size-3.5 text-ink-gray-5" /></template>
							</SidebarItem>
						</div>
					</div>
				</div>
			</div>
		</component>
	</section>
</template>
