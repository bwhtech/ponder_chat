<script setup lang="ts">
/**
 * A Dashboard's page (DashboardPage.vue) while its code arrives: its header's line and its
 * body, so nothing moves when the page takes their place. Plain markup, with no frappe-ui
 * code, as it comes with the first page. Vue gives it the page's props and slots (Shell.vue),
 * so the phone's Chats button is already in the header, where the page puts it.
 */
defineOptions({ inheritAttrs: false });
</script>

<template>
	<div class="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="dashboard-placeholder" aria-busy="true">
		<header data-slot="chat-header" class="flex min-h-12 shrink-0 border-b border-outline-gray-1">
			<div class="flex min-w-0 flex-1 items-center gap-2 px-4 sm:px-5">
				<slot name="start" />
				<div class="flex h-[1lh] min-w-0 flex-1 items-center text-lg-medium">
					<span class="h-4 w-56 max-w-full animate-pulse rounded-4 bg-surface-gray-3 motion-reduce:animate-none" />
				</div>
			</div>
		</header>
		<div class="min-h-0 flex-1 bg-surface-gray-1">
			<p class="sr-only" role="status">Opening dashboard…</p>
		</div>
	</div>
</template>
