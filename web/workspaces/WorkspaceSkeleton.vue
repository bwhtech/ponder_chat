<script setup lang="ts">
import { Skeleton } from "frappe-ui";

/** `moreChats`: the chats already known here pass a phone's three, so "View all" will follow them. */
defineProps<{ moreChats?: boolean }>();
</script>

<template>
	<!--
		The workspace's Bento Grid (WorkspacePage.vue) while it loads, if that takes long: mirrors
		Your chats + Dashboards on the left and the unified Instructions / Sources / Connectors card
		on the right so content resolves with minimal shift.
	-->
	<div class="grid grid-cols-1 items-start gap-8 [@container(min-width:740px)]:grid-cols-[minmax(0,1.3fr)_minmax(0,0.85fr)]" aria-hidden="true" data-slot="workspace-skeleton">
		<div class="flex min-w-0 flex-col gap-8">
			<div class="space-y-1 sm:space-y-2.5">
				<div class="flex h-7 items-center"><Skeleton class="h-3.5 w-20 rounded-4 sm:h-4 sm:w-24" /></div>
				<div class="sm:space-y-1">
					<div v-for="(width, index) in ['w-56', 'w-44', 'w-52', 'w-36']" :key="width" class="flex h-11 items-center gap-2.5 sm:h-10" :class="{ 'max-sm:hidden': index === 3 }">
						<span class="flex size-5 shrink-0 items-center justify-center"><Skeleton class="size-4 rounded-full" /></span>
						<Skeleton :class="['h-3.5 max-w-[60%] rounded-4', width]" />
						<Skeleton class="ml-auto h-3 w-6 shrink-0 rounded-4 sm:w-16" />
					</div>
					<!-- Its place is kept, so Dashboards does not drop a row when the page arrives. -->
					<div v-if="moreChats" class="flex h-11 items-center ps-[30px] sm:hidden"><Skeleton class="h-3.5 w-24 rounded-4" /></div>
				</div>
			</div>
			<div class="space-y-1 sm:space-y-3">
				<div class="flex h-7 items-center"><Skeleton class="h-3.5 w-20 rounded-4 sm:h-4 sm:w-24" /></div>
				<div class="grid grid-cols-1 sm:grid-cols-2 sm:gap-2">
					<div
						v-for="item in 2"
						:key="item"
						:class="{ 'max-sm:hidden': item === 2 }"
						class="flex min-h-11 items-center gap-2.5 py-1.5 sm:rounded-4 sm:border sm:border-outline-gray-1 sm:bg-surface-base sm:p-2.5"
					>
						<span class="flex size-5 shrink-0 items-center justify-center sm:size-8"><Skeleton class="size-4 rounded-1 sm:size-8 sm:rounded-4" /></span>
						<div class="min-w-0 flex-1 space-y-1.5">
							<Skeleton class="h-3.5 w-28 rounded-4" />
							<Skeleton class="h-3 w-36 rounded-4" />
						</div>
					</div>
				</div>
			</div>
		</div>

		<div class="flex flex-col gap-8 sm:gap-0 sm:divide-y sm:divide-outline-gray-1 sm:rounded-5 sm:border sm:border-outline-gray-1 sm:bg-surface-gray-1/40">
			<div class="space-y-1 sm:space-y-3 sm:p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-3.5 w-20 rounded-4 sm:h-4 sm:w-24" /></div>
				<div class="flex gap-2.5 py-2 sm:block sm:rounded-4 sm:bg-surface-base sm:px-3.5 sm:py-3 sm:ring-1 sm:ring-inset sm:ring-outline-gray-1">
					<span class="flex size-5 shrink-0 items-center justify-center sm:hidden"><Skeleton class="size-4 rounded-1" /></span>
					<div class="min-w-0 flex-1 space-y-2.5">
						<Skeleton v-for="width in ['w-full', 'w-11/12', 'w-2/3']" :key="width" :class="['h-3.5 rounded-4', width, { 'max-sm:hidden': width === 'w-2/3' }]" />
					</div>
				</div>
			</div>
			<div class="space-y-1 sm:space-y-3 sm:p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-3.5 w-16 rounded-4 sm:h-4 sm:w-20" /></div>
				<div>
					<div class="mb-2 space-y-1 max-sm:space-y-0">
						<div v-for="width in ['w-44', 'w-36', 'w-40']" :key="width" class="flex h-8 items-center gap-2.5 max-sm:h-11">
							<span class="flex size-5 shrink-0 items-center justify-center"><Skeleton class="size-4 rounded-1" /></span>
							<Skeleton :class="['h-3.5 max-w-full rounded-4', width]" />
						</div>
					</div>
					<div class="flex gap-2"><Skeleton v-for="button in 2" :key="button" class="h-7 flex-1 rounded-4" /></div>
				</div>
			</div>
			<div class="space-y-1 sm:space-y-3 sm:p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-3.5 w-20 rounded-4 sm:h-4 sm:w-24" /></div>
				<div class="flex min-h-11 items-center gap-2.5 sm:gap-3">
					<Skeleton class="size-5 shrink-0 rounded-3 sm:size-7" />
					<Skeleton class="h-3.5 w-32 rounded-4" />
					<!-- A phone's row most often asks to connect; a wide one shows the switch. -->
					<Skeleton class="ml-auto h-7 w-20 shrink-0 rounded-4 sm:h-5 sm:w-9 sm:rounded-full" />
				</div>
			</div>
		</div>
	</div>
</template>
