<script setup lang="ts">
import { Button, Dropdown, SidebarItem, SidebarLabel } from "frappe-ui";
import { computed } from "vue";
import { prefetchWorkspaceChats } from "../threads";
import { accessIcon, openWorkspace, pinWorkspace, prefetchWorkspace, sharedWith, workspaces, workspacesLoaded, type WorkspaceSummary } from "./store";
import { hideIntro, introHidden } from "./intro";
import WorkspaceIntro from "./WorkspaceIntro.vue";
import WorkspaceRowsSkeleton from "./WorkspaceRowsSkeleton.vue";

/**
 * The sidebar's workspaces, above the chats (ChatsPanel.vue): the ones the person pinned
 * first, then the newest made first, each with the icon of its kind. Each row has a menu,
 * as a chat row has (ThreadList.vue), with Pin or Unpin; a pinned row moves to the top as
 * a chat does when it is active again, and shows a pin after its name. The + makes a new one.
 * With no workspace yet, a card says what one is for (WorkspaceIntro.vue), under its own
 * "Workspaces" title, so the section's label is not shown; once its × hides it, the label and
 * a "New workspace" row take its place. When the card leaves, it folds up, so what is under
 * it moves up with it, not at once. WorkspaceRowsPlaceholder.vue
 * draws the same rows while this chunk loads.
 *
 * Pointing at a row, focusing it or touching it fetches the workspace and the person's chats
 * in it ahead of the click, so its page shows at once, as a chat row does (ThreadList.vue).
 */
const props = defineProps<{ highlight: boolean }>();
const emit = defineEmits<{ select: [slug: string]; create: [] }>();

function menu(workspace: WorkspaceSummary) {
	return workspace.pinned
		? [{ label: "Unpin", icon: "lucide-pin-off", onClick: () => void pinWorkspace(workspace.id, false) }]
		: [{ label: "Pin", icon: "lucide-pin", onClick: () => void pinWorkspace(workspace.id, true) }];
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

function prefetch(workspace: WorkspaceSummary) {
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
							icon="lucide-plus"
							aria-label="New workspace"
							class="touch-target !text-ink-gray-6 hover:!text-ink-gray-8"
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
		<!-- A new or newly pinned workspace slides in at the top; the others move down: the chat rows' motion. -->
		<TransitionGroup
			v-if="workspacesLoaded && workspaces.length"
			tag="div"
			class="relative space-y-0.5"
			leave-active-class="absolute inset-x-0 transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
			leave-to-class="opacity-0"
			enter-active-class="transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-none"
			enter-from-class="-translate-y-1 opacity-0"
			move-class="transition-transform duration-200 ease-out-strong motion-reduce:transition-none"
		>
			<SidebarItem
				v-for="workspace in workspaces"
				:key="workspace.id"
				class="menu-over-title !h-7 [@media(pointer:coarse)]:!h-11"
				:label="workspace.name"
				:aria-label="workspace.pinned ? `${workspace.name}, pinned` : workspace.name"
				:active="isOpen(workspace)"
				:title="`${workspace.name} · ${sharedWith(workspace)}`"
				@click="emit('select', workspace.slug)"
				@pointerenter="prefetch(workspace)"
				@focusin="prefetch(workspace)"
				@touchstart.passive="prefetch(workspace)"
			>
				<template #prefix><span :class="[accessIcon(workspace), 'size-4 text-ink-gray-6']" aria-hidden="true" /></template>
				<!-- The name gives way before the pin, so the pin stays in view; the row's name says "pinned" for screen readers. -->
				<span class="flex min-w-0 flex-1 items-center" data-slot="row-title">
					<span class="truncate text-sm leading-tighter">{{ workspace.name }}</span>
					<span v-if="workspace.pinned" class="lucide-pin ml-1.5 size-3.5 shrink-0 text-ink-gray-5" aria-hidden="true" data-slot="workspace-pin" />
				</span>
				<template #suffix>
					<Dropdown :options="menu(workspace)" align="end">
						<template #trigger>
							<button
								type="button"
								class="relative flex size-6 items-center justify-center rounded-4 text-ink-gray-5 opacity-0 transition-[color,opacity] duration-150 ease-out-strong after:absolute after:-inset-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-2.5 hover:text-ink-gray-8 focus-visible:opacity-100 active:text-ink-gray-9 aria-expanded:opacity-100 data-[state=open]:opacity-100 group-hover/sidebar-item:opacity-100 group-focus-within/sidebar-item:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100"
								:class="{ 'opacity-100': isOpen(workspace) }"
								:aria-label="`Actions for “${workspace.name}”`"
							>
								<span class="lucide-ellipsis size-4" aria-hidden="true" />
							</button>
						</template>
					</Dropdown>
				</template>
			</SidebarItem>
		</TransitionGroup>
	</section>
</template>
