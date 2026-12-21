<script setup lang="ts">
import { Skeleton } from "frappe-ui";
</script>

<template>
	<!--
		The workspace's column (WorkspacePage.vue) while it loads, if that takes long: mirrors the
		populated layout ("Your chats", full-width Instructions and Connectors, then Sources beside People)
		so content resolves with minimal shift.
	-->
	<div class="flex flex-col gap-6" aria-hidden="true" data-slot="workspace-skeleton">
		<div class="space-y-1.5">
			<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
			<div class="space-y-0.5">
				<div v-for="width in ['w-56', 'w-40', 'w-48']" :key="width" class="flex h-9 items-center gap-2.5">
					<Skeleton class="size-5 shrink-0 rounded-full" />
					<Skeleton :class="['h-3.5 max-w-[60%] rounded-4', width]" />
					<Skeleton class="ml-auto h-3 w-16 shrink-0 rounded-4" />
				</div>
			</div>
		</div>
		<div class="[container-type:inline-size]">
			<div class="grid gap-y-6 [@container(min-width:600px)]:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)] [@container(min-width:600px)]:gap-x-8">
				<div class="col-span-full space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
					<div class="space-y-2.5 rounded-4 bg-surface-gray-1 px-3.5 py-3 ring-1 ring-inset ring-outline-gray-1">
						<Skeleton v-for="width in ['w-full', 'w-11/12', 'w-2/3']" :key="width" :class="['h-3.5 rounded-4', width]" />
					</div>
				</div>
				<div class="col-span-full space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
					<div class="space-y-1">
						<div v-for="width in ['w-32', 'w-28']" :key="width" class="flex min-h-11 items-center gap-3">
							<Skeleton class="size-7 shrink-0 rounded-3" />
							<Skeleton :class="['h-3.5 rounded-4', width]" />
							<Skeleton class="ml-auto h-5 w-9 shrink-0 rounded-full" />
						</div>
					</div>
				</div>
				<div class="space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-20 rounded-4" /></div>
					<div class="space-y-1">
						<div v-for="width in ['w-44', 'w-36']" :key="width" class="flex min-h-10 items-center gap-2.5">
							<Skeleton class="size-4 shrink-0 rounded-1" />
							<div class="min-w-0 flex-1 space-y-1.5">
								<Skeleton :class="['h-3.5 max-w-full rounded-4', width]" />
								<Skeleton class="h-3 w-12 rounded-4" />
							</div>
						</div>
					</div>
				</div>
				<div class="space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-16 rounded-4" /></div>
					<div class="space-y-0.5">
						<div v-for="width in ['w-24', 'w-28']" :key="width" class="flex h-8 items-center gap-2.5">
							<Skeleton class="size-5 shrink-0 rounded-full" />
							<Skeleton :class="['h-3.5 rounded-4', width]" />
							<Skeleton class="ml-auto h-3 w-10 shrink-0 rounded-4" />
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>
</template>
