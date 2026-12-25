<script setup lang="ts">
import { Button, Sidebar, SidebarHeader, type DropdownOptions } from "frappe-ui";
import { computed } from "vue";
import { me } from "./account";
import { appName } from "./brand";
import BrandLogo from "./BrandLogo.vue";
import CreditMeter from "./CreditMeter.vue";
import { credits as creditCount } from "./numbers";
import { setSidebarCollapsed, sidebarCollapsed, sidebarShortcutLabel } from "./sidebar";
import ThreadList from "./ThreadList.vue";
import WorkspaceRows from "./workspaces/WorkspaceRows.vue";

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
}>();

const shortcut = sidebarShortcutLabel();
const creditsLabel = computed(() => (me.value ? `Credits left: ${creditCount(me.value.credits.remaining)} of ${creditCount(me.value.credits.limit)}` : "Credits left"));
</script>

<template>
	<div v-if="!sheet" data-slot="sidebar-slot" :data-state="sidebarCollapsed ? 'collapsed' : 'expanded'" class="relative hidden h-full shrink-0 md:block">
		<Sidebar
			class="sidebar-panel absolute inset-y-0 left-0 border-r border-outline-gray-1"
			width="16rem"
			:collapsible="false"
			:aria-hidden="sidebarCollapsed || undefined"
			:inert="sidebarCollapsed || undefined"
			aria-label="Chats"
		>
			<div class="sidebar-beat flex h-12 shrink-0 items-center" style="--beat-delay: 0ms">
				<SidebarHeader class="min-w-0 flex-1 pr-0" :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" />
				<Button
					variant="ghost"
					icon="lucide-panel-left-close"
					aria-label="Collapse sidebar"
					:title="`Collapse sidebar (${shortcut})`"
					data-slot="sidebar-collapse"
					class="mr-1.5 shrink-0 !text-ink-gray-6 transition-transform duration-150 ease-out-strong active:scale-[0.92] motion-reduce:transform-none"
					@click="setSidebarCollapsed(true)"
				/>
			</div>
			<div class="sidebar-beat flex min-h-0 flex-1 flex-col px-2" style="--beat-delay: 32ms">
				<ThreadList scroll :highlight="highlight" @select="emit('select', $event)">
					<template #action>
						<button
							type="button"
							class="group flex h-8 min-w-0 flex-1 items-center gap-2 rounded-4 px-2 text-left text-sm font-medium text-ink-gray-8 transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:bg-surface-gray-3 [@media(pointer:coarse)]:h-11"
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
			<div v-if="me" class="sidebar-beat border-t border-outline-gray-1 px-2 py-1.5" style="--beat-delay: 64ms">
				<button
					type="button"
					:aria-label="creditsLabel"
					class="group/credits block w-full rounded-4 text-left transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 active:bg-surface-gray-3"
					@click="emit('openUsage')"
				>
					<CreditMeter :credits="me.credits" compact />
				</button>
			</div>
		</Sidebar>
	</div>
	<div v-else class="flex flex-col gap-1 px-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
		<SidebarHeader :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" class="-mx-1 -mt-2" />
		<ThreadList :highlight="highlight" @select="emit('select', $event)">
			<template #action>
				<button
					type="button"
					class="group flex h-11 min-w-0 flex-1 items-center gap-2 rounded-4 px-2 text-left text-sm font-medium text-ink-gray-8 transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:bg-surface-gray-3"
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
		<div v-if="me" class="mt-1 border-t border-outline-gray-1 pt-1.5">
			<button
				type="button"
				:aria-label="creditsLabel"
				class="group/credits block w-full rounded-4 text-left transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 active:bg-surface-gray-3"
				@click="emit('openUsage')"
			>
				<CreditMeter :credits="me.credits" compact />
			</button>
		</div>
	</div>
</template>
