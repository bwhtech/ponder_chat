<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import { Button, SidebarItem, SidebarLabel, Tooltip } from "frappe-ui";
import { nextTick, ref, TransitionGroup } from "vue";
import type { WorkspaceDashboardSidebarItem } from "../../shared/dashboards";
import { dashboardsFeature } from "../account";
import { dialog } from "../dialogs";
import SidebarNotice from "../SidebarNotice.vue";
import { prefetchWorkspaceChats, useThreads } from "../threads";
import { toast } from "../toasts";
import { askDeleteDashboard, openDashboardForm } from "./dashboard-actions";
import RowMenu from "./RowMenu.vue";
import {
	accessIcon,
	canDelete,
	canEdit,
	deleteWorkspace,
	loadWorkspaces,
	openDashboardKey,
	openWorkspace,
	pinWorkspace,
	prefetchWorkspace,
	sharedWith,
	workspaces,
	workspacesFailed,
	workspacesLoaded,
	workspacesRetrying,
	type WorkspaceSummary,
} from "./store";
import { dashboardsUnfolded, unfoldDashboards } from "./tree";
import WorkspaceRowsSkeleton from "./WorkspaceRowsSkeleton.vue";

/**
 * The sidebar's workspaces, above the chats (ChatsPanel.vue): pinned first, then newest first.
 * Each row has Pin/Unpin, Add dashboard for people who can edit it, and (for owners/org-admins)
 * Delete under a divider. Deleting the open workspace emits `openDeleted`. Each dashboard's row
 * has Edit and Delete for people who can edit; deleting the open one goes back to its workspace.
 * With no workspace yet, a "New workspace" row stands in the list.
 * The right-rail `+` button aligns directly over the dashboard fold chevron on desktop. On
 * hover-capable pointers, row `⋯` menus overlay cleanly beside the chevron without reserving
 * empty dead width at rest.
 */
const props = defineProps<{ highlight: boolean; highlightDashboard?: boolean }>();
const emit = defineEmits<{ select: [slug: string]; selectDashboard: [workspaceSlug: string, dashboardSlug: string]; create: []; openDeleted: [] }>();
const { refresh: refreshThreads } = useThreads();
const sectionRoot = ref<HTMLElement>();

async function onRetryWorkspaces() {
	const trigger = document.activeElement;
	const wasOnTrigger = trigger instanceof HTMLElement && Boolean(sectionRoot.value?.contains(trigger));
	await loadWorkspaces();
	if (!wasOnTrigger || !workspacesLoaded.value) return;
	const stillOnTrigger = document.activeElement === trigger || (!trigger.isConnected && document.activeElement === document.body);
	if (!stillOnTrigger) return;
	await nextTick();
	const target = sectionRoot.value?.querySelector<HTMLElement>('[data-slot="sidebar-item"] > :is(button, a)') ?? sectionRoot.value?.querySelector<HTMLElement>("button");
	target?.focus();
}

/** Delete sits apart, under a line, so a tap meant for Pin does not land on it. */
function menu(workspace: WorkspaceSummary) {
	const pin = workspace.pinned
		? { label: "Unpin", icon: "lucide-pin-off", onClick: () => void pinWorkspace(workspace.id, false) }
		: { label: "Pin", icon: "lucide-pin", onClick: () => void pinWorkspace(workspace.id, true) };
	return [
		{ group: "Workspace", hideLabel: true, options: [pin, ...(dashboardsFeature.value.enabled && canEdit(workspace) ? [addDashboard(workspace)] : [])] },
		...(canDelete(workspace)
			? [{ group: "Danger", hideLabel: true, options: [{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: () => askDelete(workspace) }] }]
			: []),
	];
}

const addDashboard = (workspace: WorkspaceSummary) => ({
	label: "Add dashboard",
	icon: "lucide-plus",
	// Its row shows at once, even where the person had folded the others away.
	onClick: () => void openDashboardForm(workspace, { onAdded: () => unfoldDashboards(workspace.id, true) }),
});

function dashboardMenu(workspace: WorkspaceSummary, dashboard: WorkspaceDashboardSidebarItem) {
	const onDeleted = () => isOpenDashboard(workspace, dashboard) && emit("select", workspace.slug);
	return [
		{ group: "Dashboard", hideLabel: true, options: [{ label: "Edit", icon: "lucide-pencil", onClick: () => void openDashboardForm(workspace, { dashboardId: dashboard.id }) }] },
		{
			group: "Danger",
			hideLabel: true,
			options: [{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: () => askDeleteDashboard(workspace.id, dashboard, onDeleted) }],
		},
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

function onMenuOpen(id: string, open: boolean) {
	if (open) {
		activeMenuId.value = id;
		openMenuId.value = id;
	} else if (openMenuId.value === id) {
		openMenuId.value = null;
	}
}

function prefetch(workspace: WorkspaceSummary) {
	mountMenu(workspace.id);
	prefetchWorkspace(workspace);
	prefetchWorkspaceChats(workspace.id);
}

function prefetchOnly(workspace: WorkspaceSummary) {
	prefetchWorkspace(workspace);
	prefetchWorkspaceChats(workspace.id);
}
</script>

<template>
	<section ref="sectionRoot" aria-label="Workspaces" class="space-y-0.5" data-slot="workspace-rows">
		<div class="flex h-6 items-center justify-between">
			<SidebarLabel class="!h-6 [&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">Workspaces</SidebarLabel>
			<Tooltip v-if="workspaces.length" text="New workspace">
				<Button
					variant="ghost"
					icon="lucide-plus"
					aria-label="New workspace"
					class="relative !size-7 !p-0 !text-ink-gray-6 transition-[color,background-color,transform] duration-150 ease-out-strong hover:!text-ink-gray-9 active:scale-[0.96] motion-reduce:transform-none [@media(pointer:coarse)]:!w-11 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-y-2 [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:content-['']"
					@click="emit('create')"
				/>
			</Tooltip>
			<span v-else-if="!workspacesLoaded && !workspacesFailed" class="flex size-7 items-center justify-center text-ink-gray-4 [@media(pointer:coarse)]:w-11" aria-hidden="true">
				<span class="lucide-plus size-4" />
			</span>
		</div>
		<WorkspaceRowsSkeleton v-if="!workspacesLoaded && !workspacesFailed" />
		<SidebarNotice
			v-else-if="!workspacesLoaded && workspacesFailed"
			message="Couldn’t load workspaces"
			alert
			action-label="Try again"
			action-aria-label="Try loading workspaces again"
			:pending="workspacesRetrying"
			@action="void onRetryWorkspaces()"
		/>
		<SidebarItem
			v-else-if="!workspaces.length"
			class="!h-7 hover:text-ink-gray-8 dark:hover:text-ink-gray-9 [@media(pointer:coarse)]:!h-11 [&_span.truncate]:[@media(pointer:coarse)]:text-[15px]"
			label="New workspace"
			data-slot="workspace-new"
			@click="emit('create')"
		>
			<template #prefix><span class="lucide-plus size-4 text-ink-gray-6" aria-hidden="true" /></template>
		</SidebarItem>
		<!-- A new or newly pinned workspace slides in at the top; skip FLIP on large lists to avoid forced layout reads. -->
		<component
			:is="workspaces.length <= FLIP_LIMIT ? TransitionGroup : 'div'"
			v-else
			v-bind="workspaces.length <= FLIP_LIMIT ? LIST_TRANSITION : undefined"
			class="relative space-y-0.5"
		>
			<div v-for="workspace in workspaces" :key="workspace.id" data-slot="workspace-tree-item">
				<SidebarItem
					class="menu-over-title !h-7 hover:text-ink-gray-8 dark:hover:text-ink-gray-9 [@media(pointer:coarse)]:!h-11"
					:class="{ 'has-tree-toggle': treeOf(workspace).length, 'bg-surface-gray-2': openMenuId === workspace.id }"
					:label="workspace.name"
					:aria-label="workspace.pinned ? `${workspace.name}, pinned` : workspace.name"
					:aria-current="isOpen(workspace) ? 'page' : undefined"
					:active="isOpen(workspace)"
					:title="`${workspace.name} · ${sharedWith(workspace)}`"
					@click="emit('select', workspace.slug)"
					@pointerenter="prefetch(workspace)"
					@focusin="prefetch(workspace)"
					@touchstart.passive="prefetchOnly(workspace)"
				>
					<template #prefix><WorkspaceIcon :name="workspace.icon" :fallback="accessIcon(workspace)" class="size-4 text-ink-gray-6" /></template>
					<!-- The name gives way before the pin, so the pin stays in view; the row's name says "pinned" for screen readers. -->
					<span class="flex min-w-0 flex-1 items-center" data-slot="row-title">
						<span
							class="truncate text-sm leading-tighter [@media(pointer:coarse)]:text-[15px]"
							:class="{ 'font-medium text-ink-gray-9': isOpen(workspace) }"
							data-slot="row-title-text"
							>{{ workspace.name }}</span
						>
						<span v-if="workspace.pinned" class="lucide-pin ml-1.5 size-3.5 shrink-0 text-ink-gray-5 dark:text-ink-gray-6" aria-hidden="true" data-slot="workspace-pin" />
					</span>
					<template #suffix>
						<!-- Fold toggle precedes row menu in DOM order so mobile Tab order matches visible left-to-right order. -->
						<button
							v-if="treeOf(workspace).length"
							type="button"
							class="relative flex h-6 w-7 items-center justify-center rounded-4 text-ink-gray-5 transition-[color,transform] duration-150 ease-out-strong after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] hover:text-ink-gray-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 active:scale-[0.96] active:text-ink-gray-9 dark:text-ink-gray-6 motion-reduce:transform-none [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:after:inset-0"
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
						<span data-slot="workspace-row-menu" class="flex items-center">
							<RowMenu
								:label="`Actions for “${workspace.name}”`"
								:options="menu(workspace)"
								:mounted="isMenuMounted(workspace.id)"
								:open="openMenuId === workspace.id"
								@mount="mountMenu(workspace.id, $event)"
								@update:open="onMenuOpen(workspace.id, $event)"
							/>
						</span>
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
								class="ms-6 !h-7 hover:text-ink-gray-8 dark:hover:text-ink-gray-9 [@media(pointer:coarse)]:!h-11 [&_span.truncate]:[@media(pointer:coarse)]:text-[15px]"
								:class="[canEdit(workspace) ? 'menu-over-title' : 'pe-2', { 'bg-surface-gray-2': openMenuId === dashboard.id }]"
								:label="dashboard.title"
								:aria-current="isOpenDashboard(workspace, dashboard) ? 'page' : undefined"
								:active="isOpenDashboard(workspace, dashboard)"
								:title="dashboard.title"
								data-slot="workspace-tree-dashboard"
								@click="emit('selectDashboard', workspace.slug, dashboard.slug)"
								@pointerenter="mountMenu(dashboard.id)"
								@focusin="mountMenu(dashboard.id)"
							>
								<template #prefix><WorkspaceIcon :name="dashboard.icon" fallback="lucide-layout-dashboard" class="size-3.5 text-ink-gray-5 dark:text-ink-gray-6" /></template>
								<span class="flex min-w-0 flex-1 items-center" data-slot="row-title">
									<span class="truncate text-sm leading-tighter" data-slot="row-title-text">{{ dashboard.title }}</span>
								</span>
								<template v-if="canEdit(workspace)" #suffix>
									<RowMenu
										:label="`Actions for “${dashboard.title}”`"
										:options="dashboardMenu(workspace, dashboard)"
										:mounted="isMenuMounted(dashboard.id)"
										:open="openMenuId === dashboard.id"
										@mount="mountMenu(dashboard.id, $event)"
										@update:open="onMenuOpen(dashboard.id, $event)"
									/>
								</template>
							</SidebarItem>
						</div>
					</div>
				</div>
			</div>
		</component>
	</section>
</template>
