<script setup lang="ts">
import { Skeleton } from "frappe-ui";
import { me } from "./account";
import { appName } from "./brand";
import BrandLogo from "./BrandLogo.vue";
import { sidebarCollapsed } from "./sidebar";
import ThreadRowsSkeleton from "./ThreadRowsSkeleton.vue";
import WorkspaceRowsPlaceholder from "./workspaces/WorkspaceRowsPlaceholder.vue";

/**
 * The chats panel (ChatsPanel.vue) while its chunk arrives, in the sidebar or in the phone's
 * bottom sheet: the same layout, with the workspaces' rows, and skeleton rows for the chats and the credits, so nothing
 * moves when the panel takes its place. Vue gives it ChatsPanel's props (Shell.vue).
 */
defineOptions({ inheritAttrs: false });
defineProps<{ sheet?: boolean; name: string }>();
</script>

<template>
	<nav
		v-if="!sheet && !sidebarCollapsed"
		class="hidden h-full flex-shrink-0 flex-col overflow-x-hidden border-r border-outline-gray-1 bg-surface-sidebar md:flex"
		style="width: 16rem"
		aria-label="Chats"
		aria-busy="true"
	>
		<!-- frappe-ui's SidebarHeader, drawn without its menu, beside the collapse icon slot. -->
		<div class="flex h-12 shrink-0 items-center pr-2">
			<div class="flex h-12 min-w-0 flex-1 items-center pl-2.5 pr-1">
				<div class="flex h-10 w-full items-center rounded-4 px-1.5">
					<div class="size-7 shrink-0 overflow-hidden rounded-[6px]"><BrandLogo class="size-full" /></div>
					<div class="ml-2 flex flex-1 flex-col truncate text-left">
						<div class="truncate text-base-medium leading-tighter text-ink-gray-8">{{ appName }}</div>
						<div class="mt-0.5 truncate text-sm leading-tighter text-ink-gray-6">{{ name }}</div>
					</div>
					<div class="ml-2"><span class="lucide-chevron-down size-4 text-ink-gray-7" aria-hidden="true" /></div>
				</div>
			</div>
			<div class="flex size-7 shrink-0 items-center justify-center text-ink-gray-4" aria-hidden="true">
				<span class="lucide-panel-left-close size-4" />
			</div>
		</div>
		<div class="flex min-h-0 flex-1 flex-col px-2">
			<div class="flex min-h-0 flex-1 flex-col gap-3.5">
				<div class="shrink-0 pt-1.5">
					<div
						class="flex h-8 items-center overflow-hidden rounded-4 border border-outline-gray-2 bg-surface-base shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
						aria-hidden="true"
					>
						<div class="flex h-full min-w-0 flex-1 items-center gap-2 px-[7px] text-sm font-medium text-ink-gray-5">
							<span class="lucide-square-pen size-4 shrink-0 text-ink-gray-4" />
							<span>New chat</span>
						</div>
						<span class="shrink-0 self-stretch border-s border-outline-gray-2" />
						<div class="flex h-full w-8 shrink-0 items-center justify-center text-ink-gray-4">
							<span class="lucide-search size-4" />
						</div>
					</div>
				</div>
				<div class="-mx-2 flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden px-2 pb-3">
					<WorkspaceRowsPlaceholder />
					<div class="border-t border-outline-gray-1/80 dark:border-outline-gray-2/70" aria-hidden="true" />
					<ThreadRowsSkeleton />
				</div>
			</div>
		</div>
		<div v-if="me" class="border-t border-outline-gray-1 px-2 py-1.5">
			<div class="flex h-8 items-center gap-2 rounded-4 px-2">
				<span class="size-4 shrink-0 rounded-full border border-outline-gray-3 bg-surface-gray-2" aria-hidden="true" />
				<Skeleton class="h-3 w-24 rounded-4" />
			</div>
		</div>
	</nav>
	<div v-else-if="sheet" data-slot="sidebar-sheet" class="flex min-h-full flex-col" aria-busy="true">
		<div class="sheet-sticky-header sticky top-0 z-20 mx-px border-b border-outline-gray-1 bg-surface-base px-[7px] pb-2">
			<div class="sheet-account-bar flex h-12 items-center gap-1">
				<div class="flex h-10 min-w-0 flex-1 items-center rounded-4 pl-2 pr-1.5">
					<div class="size-7 shrink-0 overflow-hidden rounded-[6px]"><BrandLogo class="size-full" /></div>
					<div class="ml-2 flex flex-1 flex-col truncate text-left">
						<div class="truncate text-base-medium leading-tighter text-ink-gray-8">{{ appName }}</div>
						<div class="mt-0.5 truncate text-sm leading-tighter text-ink-gray-6">{{ name }}</div>
					</div>
					<div class="ml-2"><span class="lucide-chevron-down size-4 text-ink-gray-7" aria-hidden="true" /></div>
				</div>
				<div class="flex size-11 shrink-0 items-center justify-center text-ink-gray-4" aria-hidden="true">
					<span class="lucide-x size-5" />
				</div>
			</div>
			<div
				class="mt-1 flex h-11 items-center overflow-hidden rounded-4 border border-outline-gray-2 bg-surface-base shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
				aria-hidden="true"
			>
				<div class="flex h-full min-w-0 flex-1 items-center gap-2 px-[7px] text-[15px] font-medium text-ink-gray-5">
					<span class="lucide-square-pen size-4 shrink-0 text-ink-gray-4" />
					<span>New chat</span>
				</div>
				<span class="shrink-0 self-stretch border-s border-outline-gray-2" />
				<div class="flex h-full w-11 shrink-0 items-center justify-center text-ink-gray-4">
					<span class="lucide-search size-4" />
				</div>
			</div>
		</div>
		<div class="flex flex-1 flex-col gap-3.5 px-2 pb-3 pt-1.5">
			<WorkspaceRowsPlaceholder />
			<div class="border-t border-outline-gray-1/80 dark:border-outline-gray-2/70" aria-hidden="true" />
			<ThreadRowsSkeleton />
		</div>
		<div
			v-if="me"
			class="sheet-sticky-footer sticky bottom-0 z-20 mx-px mt-auto border-t border-outline-gray-1 bg-surface-base px-[7px] pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
		>
			<div class="flex h-11 items-center gap-2 rounded-4 px-2">
				<span class="size-4 shrink-0 rounded-full border border-outline-gray-3 bg-surface-gray-2" aria-hidden="true" />
				<Skeleton class="h-3 w-24 rounded-4" />
			</div>
		</div>
	</div>
</template>
