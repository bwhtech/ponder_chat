<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import { dashboardsFeature } from "../account";
import { accessIcon, workspaces, workspacesLoaded, type WorkspaceSummary } from "./store";
import { dashboardsUnfolded } from "./tree";
import WorkspaceRowsSkeleton from "./WorkspaceRowsSkeleton.vue";

/**
 * The sidebar's workspaces (WorkspaceRows.vue) while the chats panel loads: the same label,
 * right-rail `+`, vertical tree guide, and rows (or the "New workspace" row when empty),
 * drawn without frappe-ui's sidebar code.
 */
const treeOf = (workspace: WorkspaceSummary) => (dashboardsFeature.value.enabled ? workspace.dashboards : []);
</script>

<template>
	<div class="space-y-0.5" data-slot="workspace-rows-placeholder">
		<div class="flex h-6 items-center justify-between">
			<div class="flex h-6 items-center pl-2"><h3 class="text-xs-medium leading-tighter text-ink-gray-6">Workspaces</h3></div>
			<span v-if="workspaces.length || !workspacesLoaded" class="flex size-7 items-center justify-center text-ink-gray-5 [@media(pointer:coarse)]:w-11" aria-hidden="true">
				<span class="lucide-plus size-4" />
			</span>
		</div>
		<WorkspaceRowsSkeleton v-if="!workspacesLoaded" />
		<div v-else-if="!workspaces.length" class="flex h-7 items-center rounded-4 pl-2 text-ink-gray-6 [@media(pointer:coarse)]:h-11">
			<span class="lucide-plus size-4 shrink-0" aria-hidden="true" />
			<span class="ml-2 truncate text-sm leading-tighter [@media(pointer:coarse)]:text-[15px]">New workspace</span>
		</div>
		<template v-else>
			<template v-for="workspace in workspaces" :key="workspace.id">
				<div class="flex h-7 items-center rounded-4 pl-2 text-ink-gray-6 [@media(pointer:coarse)]:h-11" :class="treeOf(workspace).length ? 'pr-0' : 'pr-2'">
					<WorkspaceIcon :name="workspace.icon" :fallback="accessIcon(workspace)" class="size-4 shrink-0" />
					<span class="ml-2 truncate text-sm leading-tighter [@media(pointer:coarse)]:text-[15px]">{{ workspace.name }}</span>
					<span v-if="workspace.pinned" class="lucide-pin ml-1.5 size-3.5 shrink-0 text-ink-gray-5" aria-hidden="true" />
					<span
						v-if="treeOf(workspace).length"
						class="ml-auto flex h-6 w-7 shrink-0 items-center justify-center text-ink-gray-5 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
					>
						<span class="lucide-chevron-right size-3.5" :class="{ 'rotate-90': dashboardsUnfolded(workspace.id) }" aria-hidden="true" />
					</span>
				</div>
				<div
					v-if="dashboardsUnfolded(workspace.id) && treeOf(workspace).length"
					class="relative space-y-0.5 pt-0.5 before:absolute before:inset-y-1 before:start-4 before:border-s before:border-outline-gray-2"
				>
					<div v-for="dashboard in treeOf(workspace)" :key="dashboard.id" class="ms-6 flex h-7 items-center rounded-4 pl-2 pr-2 text-ink-gray-6 [@media(pointer:coarse)]:h-11">
						<WorkspaceIcon :name="dashboard.icon" fallback="lucide-layout-dashboard" class="size-3.5 shrink-0" />
						<span class="ml-2 truncate text-sm leading-tighter [@media(pointer:coarse)]:text-[15px]">{{ dashboard.title }}</span>
					</div>
				</div>
			</template>
		</template>
	</div>
</template>
