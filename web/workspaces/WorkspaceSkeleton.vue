<script setup lang="ts">
import { Skeleton } from "frappe-ui";
</script>

<template>
	<!--
		The workspace's column (WorkspacePage.vue) while it loads, if that takes long: a list shaped like "Your chats"
		(WorkspaceChats.vue), then the sections, Instructions beside Sources (WorkspaceAbout.vue). Until the person's
		chats are here, the top may still turn out to be the setup cards, and the sections depend on the workspace,
		so the headings are bars too.
	-->
	<div class="flex flex-col gap-8" aria-hidden="true" data-slot="workspace-skeleton">
		<div class="space-y-3">
			<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
			<div class="space-y-0.5">
				<div v-for="width in ['w-56', 'w-40', 'w-48']" :key="width" class="flex h-10 items-center gap-2.5">
					<Skeleton class="size-4 shrink-0 rounded-full" />
					<Skeleton :class="['h-3.5 max-w-[60%] rounded-4', width]" />
					<Skeleton class="ml-auto h-3 w-16 shrink-0 rounded-4" />
				</div>
			</div>
		</div>
		<div class="[container-type:inline-size]">
			<div class="grid gap-8 [@container(min-width:600px)]:grid-cols-2">
				<div class="space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-24 rounded-4" /></div>
					<div class="space-y-2.5 pt-1">
						<Skeleton v-for="width in ['w-full', 'w-11/12', 'w-2/3']" :key="width" :class="['h-3.5 rounded-4', width]" />
					</div>
				</div>
				<div class="space-y-3">
					<div class="flex h-7 items-center"><Skeleton class="h-4 w-20 rounded-4" /></div>
					<div class="space-y-1">
						<div v-for="width in ['w-52', 'w-44']" :key="width" class="flex min-h-11 items-center gap-2.5">
							<Skeleton class="size-4 shrink-0 rounded-1" />
							<div class="min-w-0 flex-1 space-y-1.5">
								<Skeleton :class="['h-3.5 max-w-full rounded-4', width]" />
								<Skeleton class="h-3 w-12 rounded-4" />
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>
</template>
