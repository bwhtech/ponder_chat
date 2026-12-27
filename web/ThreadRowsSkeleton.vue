<script setup lang="ts">
import { Skeleton } from "frappe-ui";
</script>

<template>
	<!-- The chats while they load: two grouped sections shaped like Today/Yesterday (ThreadList.vue, SidebarPlaceholder.vue). -->
	<div class="flex flex-col gap-3.5" aria-busy="true" aria-label="Loading chats">
		<div class="space-y-0.5">
			<div class="flex h-6 items-center px-2">
				<Skeleton class="h-2.5 w-12 rounded-4" />
			</div>
			<div v-for="width in ['w-40', 'w-32', 'w-44']" :key="width" class="flex h-7 items-center px-2 [@media(pointer:coarse)]:h-11">
				<Skeleton :class="['h-3 rounded-4 [@media(pointer:coarse)]:h-3.5', width]" />
			</div>
		</div>
		<div class="space-y-0.5">
			<div class="flex h-6 items-center px-2">
				<Skeleton class="h-2.5 w-16 rounded-4" />
			</div>
			<div v-for="width in ['w-36', 'w-28', 'w-40']" :key="width" class="flex h-7 items-center px-2 [@media(pointer:coarse)]:h-11">
				<Skeleton :class="['h-3 rounded-4 [@media(pointer:coarse)]:h-3.5', width]" />
			</div>
		</div>
	</div>
</template>
