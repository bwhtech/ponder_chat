<script setup lang="ts">
import { Button, Sidebar, SidebarHeader, Tooltip, type DropdownOptions } from "frappe-ui";
import { computed, nextTick, ref, watch } from "vue";
import { me } from "./account";
import { appName } from "./brand";
import BrandLogo from "./BrandLogo.vue";
import CreditMeter from "./CreditMeter.vue";
import { credits as creditCount } from "./numbers";
import { setSidebarCollapsed, sidebarCollapsed, sidebarShortcutLabel, sidebarToggleInstant } from "./sidebar";
import ThreadList from "./ThreadList.vue";
import { useThreads } from "./threads";
import WorkspaceRows from "./workspaces/WorkspaceRows.vue";
import { loadWorkspaces, workspacesFailed, workspacesLoaded, workspacesRetrying } from "./workspaces/store";

/**
 * The chats: the account menu, New chat and search, the workspaces and the chats, and a
 * quiet credits row at the bottom. A sidebar on a wide screen, or the content of the bottom
 * sheet on a phone (`sheet`). Its own chunk: a phone draws it only when the sheet opens, and
 * a wide screen fetches it beside the page's first code (server/boot-page.ts), so it does
 * not wait for it (Shell.vue). `highlight` marks the open chat; `highlightWorkspace` the open
 * workspace page; `highlightDashboard` the open Dashboard, under its workspace.
 */
defineProps<{ sheet?: boolean; name: string; menu: DropdownOptions; highlight: boolean; highlightWorkspace: boolean; highlightDashboard?: boolean }>();
const emit = defineEmits<{
	select: [id: string];
	newChat: [];
	selectWorkspace: [id: string];
	selectDashboard: [workspaceSlug: string, dashboardSlug: string];
	newWorkspace: [];
	openUsage: [];
	close: [];
}>();

const shortcut = sidebarShortcutLabel();
const creditsLabel = computed(() => (me.value ? `Credits left: ${creditCount(me.value.credits.remaining)} of ${creditCount(me.value.credits.limit)}` : "Credits left"));
const slotRoot = ref<HTMLElement>();
const sheetRoot = ref<HTMLElement>();
const combinedRetrying = ref(false);
const { listLoaded, listFailed, listRetrying, refresh } = useThreads();

async function retryCombined() {
	if (combinedRetrying.value) return;
	const root = slotRoot.value ?? sheetRoot.value;
	const trigger = document.activeElement;
	const wasOnTrigger = trigger instanceof HTMLElement && Boolean(root?.contains(trigger));
	combinedRetrying.value = true;
	let stillOnTrigger = false;
	try {
		await Promise.all([loadWorkspaces(), refresh()]);
	} finally {
		stillOnTrigger = wasOnTrigger && document.activeElement === trigger;
		combinedRetrying.value = false;
	}
	if (!stillOnTrigger) return;
	await nextTick();
	const target =
		root?.querySelector<HTMLElement>('[data-slot="sidebar-notice-action"]') ??
		root?.querySelector<HTMLElement>('[data-slot="sidebar-item"] > :is(button, a)') ??
		root?.querySelector<HTMLElement>("button");
	target?.focus();
}

const combinedError = computed(() => {
	const bothFailed = !workspacesLoaded.value && workspacesFailed.value && !listLoaded.value && listFailed.value;
	if (!bothFailed && !combinedRetrying.value) return null;
	return {
		pending: combinedRetrying.value || workspacesRetrying.value || listRetrying.value,
		onRetry: () => void retryCombined(),
	};
});

watch(sidebarCollapsed, async (collapsed) => {
	if (collapsed) return;
	const active = document.activeElement;
	if (active instanceof HTMLElement && active.closest('[data-slot="sidebar-header-controls"]') && active.matches(":focus-visible")) {
		await nextTick();
		slotRoot.value?.querySelector<HTMLButtonElement>('[data-slot="sidebar-collapse"]')?.focus();
	}
});
</script>

<template>
	<div
		v-if="!sheet"
		ref="slotRoot"
		data-slot="sidebar-slot"
		:data-state="sidebarCollapsed ? 'collapsed' : 'expanded'"
		:data-instant="sidebarToggleInstant ? 'true' : undefined"
		class="relative hidden h-full shrink-0 md:block"
	>
		<Sidebar
			class="sidebar-panel absolute inset-y-0 left-0 border-r border-outline-gray-1"
			width="16rem"
			:collapsible="false"
			:aria-hidden="sidebarCollapsed || undefined"
			:inert="sidebarCollapsed || undefined"
			aria-label="Chats"
		>
			<div class="flex h-12 shrink-0 items-center pr-2">
				<SidebarHeader class="min-w-0 flex-1 !pl-2.5 !pr-1" :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" />
				<Tooltip :text="`Collapse sidebar (${shortcut})`">
					<Button
						variant="ghost"
						icon="lucide-panel-left-close"
						aria-label="Collapse sidebar"
						data-slot="sidebar-collapse"
						class="shrink-0 !text-ink-gray-6 transition-[color,background-color,transform] duration-150 ease-out-strong active:scale-[0.96] motion-reduce:transform-none"
						@click="setSidebarCollapsed(true)"
					/>
				</Tooltip>
			</div>
			<div class="flex min-h-0 flex-1 flex-col px-2">
				<ThreadList scroll :highlight="highlight" :combined-error="combinedError" @select="emit('select', $event)">
					<template #action>
						<button
							type="button"
							class="group flex h-8 min-w-0 flex-1 items-center gap-2 rounded-4 px-2 text-left text-sm font-medium text-ink-gray-8 transition-[color,background-color,transform] duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:scale-[0.985] active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 motion-reduce:transform-none [@media(pointer:coarse)]:h-11"
							@click="emit('newChat')"
						>
							<span class="lucide-square-pen size-4 shrink-0 text-ink-gray-6 transition-colors duration-150 group-hover:text-ink-gray-8" aria-hidden="true" />
							<span class="truncate">New chat</span>
						</button>
					</template>
					<WorkspaceRows
						:highlight="highlightWorkspace"
						:highlight-dashboard="highlightDashboard"
						@select="emit('selectWorkspace', $event)"
						@select-dashboard="(workspace, dashboard) => emit('selectDashboard', workspace, dashboard)"
						@create="emit('newWorkspace')"
						@open-deleted="emit('newChat')"
					/>
				</ThreadList>
			</div>
			<div v-if="me" class="border-t border-outline-gray-1 px-2 py-1.5">
				<button
					type="button"
					:aria-label="creditsLabel"
					class="group/credits block w-full rounded-4 text-left transition-[background-color,transform] duration-150 ease-out-strong hover:bg-surface-gray-2 active:scale-[0.985] active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 motion-reduce:transform-none"
					@click="emit('openUsage')"
				>
					<CreditMeter :credits="me.credits" compact />
				</button>
			</div>
		</Sidebar>
	</div>
	<div v-else ref="sheetRoot" data-slot="sidebar-sheet" class="flex min-h-full flex-col">
		<ThreadList sheet :highlight="highlight" :combined-error="combinedError" class="flex-1" @select="emit('select', $event)">
			<template #header>
				<div class="flex h-12 items-center gap-1">
					<SidebarHeader :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" class="min-w-0 flex-1 !pl-0.5 !pr-0" />
					<button
						type="button"
						aria-label="Close"
						class="flex size-11 shrink-0 items-center justify-center rounded-4 text-ink-gray-6 transition-[color,background-color,transform] duration-150 ease-out-strong active:scale-[0.96] active:bg-surface-gray-3 active:text-ink-gray-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 motion-reduce:transform-none"
						@click="emit('close')"
					>
						<span class="lucide-x size-5" aria-hidden="true" />
					</button>
				</div>
			</template>
			<template #action>
				<button
					type="button"
					class="group flex h-11 min-w-0 flex-1 items-center gap-2 rounded-4 px-2 text-left text-[15px] font-medium text-ink-gray-8 transition-[color,background-color,transform] duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:scale-[0.985] active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 motion-reduce:transform-none"
					@click="emit('newChat')"
				>
					<span class="lucide-square-pen size-4 shrink-0 text-ink-gray-6 transition-colors duration-150 group-hover:text-ink-gray-8" aria-hidden="true" />
					<span class="truncate">New chat</span>
				</button>
			</template>
			<WorkspaceRows
				:highlight="highlightWorkspace"
				:highlight-dashboard="highlightDashboard"
				@select="emit('selectWorkspace', $event)"
				@select-dashboard="(workspace, dashboard) => emit('selectDashboard', workspace, dashboard)"
				@create="emit('newWorkspace')"
				@open-deleted="emit('newChat')"
			/>
		</ThreadList>
		<div
			v-if="me"
			class="sheet-sticky-footer sticky bottom-0 z-20 mx-px mt-auto border-t border-outline-gray-1 bg-surface-base px-[7px] pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
		>
			<!-- Soft gradient veil above the opaque footer hairline so scrolled rows fade cleanly without hiding the border. -->
			<div data-slot="sheet-footer-veil" class="pointer-events-none absolute -top-[17px] inset-x-0 h-4 bg-gradient-to-t from-surface-base to-transparent" aria-hidden="true" />
			<button
				type="button"
				:aria-label="creditsLabel"
				class="group/credits block w-full rounded-4 text-left transition-[background-color,transform] duration-150 ease-out-strong active:scale-[0.985] active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4 motion-reduce:transform-none"
				@click="emit('openUsage')"
			>
				<CreditMeter :credits="me.credits" compact />
			</button>
		</div>
	</div>
</template>
