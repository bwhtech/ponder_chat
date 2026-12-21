<script setup lang="ts">
import { Skeleton } from "frappe-ui";
</script>

<template>
	<!--
		The workspace's Bento Grid (WorkspacePage.vue) while it loads, if that takes long: mirrors
		Your chats + Dashboards on the left and the unified Instructions / Sources / Connectors card
		on the right so content resolves with minimal shift.
	-->
	<div class="grid grid-cols-1 items-start gap-8 [@container(min-width:740px)]:grid-cols-[minmax(0,1.3fr)_minmax(0,0.85fr)]" aria-hidden="true" data-slot="workspace-skeleton">
		<div class="flex min-w-0 flex-col gap-8">
			<div class="space-y-2.5">
				<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
				<div class="space-y-1">
					<div v-for="width in ['w-56', 'w-44', 'w-52', 'w-36']" :key="width" class="flex h-10 items-center gap-2.5">
						<Skeleton class="size-5 shrink-0 rounded-full" />
						<Skeleton :class="['h-3.5 max-w-[60%] rounded-4', width]" />
						<Skeleton class="ml-auto h-3 w-16 shrink-0 rounded-4" />
					</div>
				</div>
			</div>
			<div class="space-y-3">
				<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
				<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
					<div v-for="item in 2" :key="item" class="flex items-center gap-2.5 rounded-4 border border-outline-gray-1 bg-surface-base p-2.5">
						<Skeleton class="size-8 shrink-0 rounded-4" />
						<div class="min-w-0 flex-1 space-y-1.5">
							<Skeleton class="h-3.5 w-28 rounded-4" />
							<Skeleton class="h-3 w-36 rounded-4" />
						</div>
					</div>
				</div>
			</div>
		</div>

		<div class="divide-y divide-outline-gray-1 rounded-5 border border-outline-gray-1 bg-surface-gray-1/40">
			<div class="space-y-3 p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
				<div class="space-y-2.5 rounded-4 bg-surface-base px-3.5 py-3 ring-1 ring-inset ring-outline-gray-1">
					<Skeleton v-for="width in ['w-full', 'w-11/12', 'w-2/3']" :key="width" :class="['h-3.5 rounded-4', width]" />
				</div>
			</div>
			<div class="space-y-3 p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-4 w-20 rounded-4" /></div>
				<div class="space-y-1.5">
					<div v-for="width in ['w-44', 'w-36']" :key="width" class="flex min-h-10 items-center gap-2.5">
						<Skeleton class="size-4 shrink-0 rounded-1" />
						<div class="min-w-0 flex-1 space-y-1.5">
							<Skeleton :class="['h-3.5 max-w-full rounded-4', width]" />
							<Skeleton class="h-3 w-12 rounded-4" />
						</div>
					</div>
				</div>
			</div>
			<div class="space-y-3 p-4">
				<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
				<div class="flex min-h-11 items-center gap-3">
					<Skeleton class="size-7 shrink-0 rounded-3" />
					<Skeleton class="h-3.5 w-32 rounded-4" />
					<Skeleton class="ml-auto h-5 w-9 shrink-0 rounded-full" />
				</div>
			</div>
		</div>
	</div>
</template>
