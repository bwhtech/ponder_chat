<script setup lang="ts">
import { Button, Sidebar, SidebarHeader, type DropdownOptions } from "frappe-ui";
import { me } from "./account";
import { appName } from "./brand";
import BrandLogo from "./BrandLogo.vue";
import CreditMeter from "./CreditMeter.vue";
import ThreadList from "./ThreadList.vue";
import SiteRows from "./sites/SiteRows.vue";
import WorkspaceRows from "./workspaces/WorkspaceRows.vue";

/**
 * The chats: the account menu, the workspaces and the chats, New chat and the credits. A
 * sidebar on a wide screen, or the content of the bottom sheet on a phone (`sheet`). Its own
 * chunk: a phone draws it only when the sheet opens, and a wide screen fetches it beside the
 * page's first code (server/boot-page.ts), so it does not wait for it (Shell.vue).
 * `highlight` marks the open chat; `highlightWorkspace` the open workspace page; `highlightDashboard`
 * the open Dashboard, under its workspace; `highlightSite` the open Frappe site.
 */
defineProps<{ sheet?: boolean; name: string; menu: DropdownOptions; highlight: boolean; highlightWorkspace: boolean; highlightDashboard?: boolean; highlightSite?: boolean }>();
const emit = defineEmits<{
	select: [id: string];
	newChat: [];
	selectWorkspace: [id: string];
	selectDashboard: [workspaceSlug: string, dashboardSlug: string];
	selectSite: [id: string];
	newWorkspace: [];
	openUsage: [];
}>();
</script>

<template>
	<Sidebar v-if="!sheet" class="hidden border-r border-outline-gray-1 md:flex" width="16rem" :collapsible="false" aria-label="Chats">
		<SidebarHeader :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" />
		<div class="flex min-h-0 flex-1 flex-col px-2">
			<ThreadList scroll :highlight="highlight" @select="emit('select', $event)">
				<SiteRows :highlight="highlightSite" @select="emit('selectSite', $event)" />
				<WorkspaceRows
					:highlight="highlightWorkspace"
					:highlight-dashboard="highlightDashboard"
					@select="emit('selectWorkspace', $event)"
					@select-dashboard="(workspace, dashboard) => emit('selectDashboard', workspace, dashboard)"
					@create="emit('newWorkspace')"
				/>
			</ThreadList>
		</div>
		<!-- The main action, under the list: always in the same place, however long the list grows.
		     Its content starts on the sidebar's edges, like the search field: icon at 16px, label at 40px. -->
		<div class="px-2 pb-3 pt-3">
			<Button
				variant="outline"
				size="md"
				icon-left="lucide-square-pen"
				class="w-full !justify-start !px-2 bg-surface-base transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out-strong active:scale-[0.98] motion-reduce:transform-none"
				@click="emit('newChat')"
				>New chat</Button
			>
		</div>
		<div v-if="me" class="px-2 pb-2">
			<button type="button" class="block w-full rounded-7 text-left hover:bg-surface-gray-2 active:bg-surface-gray-3" @click="emit('openUsage')">
				<CreditMeter :credits="me.credits" />
			</button>
		</div>
	</Sidebar>
	<div v-else class="flex flex-col gap-2 px-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
		<SidebarHeader :title="appName" :subtitle="name" :logo="BrandLogo" :menu-items="menu" class="-mx-1 -mt-2" />
		<Button variant="outline" size="md" icon-left="lucide-square-pen" class="w-full !justify-start !px-2 bg-surface-base" @click="emit('newChat')">New chat</Button>
		<ThreadList :highlight="highlight" @select="emit('select', $event)">
			<SiteRows :highlight="highlightSite" @select="emit('selectSite', $event)" />
			<WorkspaceRows
				:highlight="highlightWorkspace"
				:highlight-dashboard="highlightDashboard"
				@select="emit('selectWorkspace', $event)"
				@select-dashboard="(workspace, dashboard) => emit('selectDashboard', workspace, dashboard)"
				@create="emit('newWorkspace')"
			/>
		</ThreadList>
		<div v-if="me" class="border-t border-outline-gray-1 pt-2">
			<button type="button" class="block w-full rounded-7 text-left hover:bg-surface-gray-2 active:bg-surface-gray-3" @click="emit('openUsage')">
				<CreditMeter :credits="me.credits" />
			</button>
		</div>
	</div>
</template>
