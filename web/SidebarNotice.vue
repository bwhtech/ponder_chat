<script setup lang="ts">
/**
 * One quiet status/error idiom across the sidebar (ThreadList, WorkspaceRows):
 * uniform typography, optional alert icon, and a single "Try again" pill action with
 * a 44px touch target on coarse pointers and focus-preserving aria-disabled pending feedback.
 */
const props = defineProps<{
	message: string;
	alert?: boolean;
	actionLabel?: string;
	actionAriaLabel?: string;
	pending?: boolean;
	/** Match the 12px/16px search status slot baseline (e.g. alongside "3 results"). */
	compact?: boolean;
}>();
const emit = defineEmits<{ action: [] }>();

function onAction() {
	if (props.pending) return;
	emit("action");
}
</script>

<template>
	<div
		data-slot="sidebar-notice"
		class="flex flex-col items-start gap-2 px-2 text-ink-gray-6"
		:class="compact ? 'py-0 text-xs font-medium leading-4' : 'py-1.5 text-sm leading-snug'"
		:role="alert ? 'alert' : undefined"
	>
		<div class="flex items-start gap-1.5">
			<span v-if="alert" class="lucide-circle-alert shrink-0 text-ink-gray-5 dark:text-ink-gray-6" :class="compact ? 'mt-px size-3.5' : 'mt-0.5 size-4'" aria-hidden="true" />
			<span class="text-balance">{{ message }}</span>
		</div>
		<button
			v-if="actionLabel"
			type="button"
			data-slot="sidebar-notice-action"
			:aria-label="actionAriaLabel"
			:aria-busy="pending || undefined"
			:aria-disabled="pending || undefined"
			class="relative inline-flex h-7 items-center gap-1.5 rounded-4 bg-surface-gray-2 px-2.5 text-xs font-medium text-ink-gray-8 transition-[background-color,opacity,transform] duration-150 ease-out-strong hover:bg-surface-gray-3 active:scale-[0.96] active:bg-surface-gray-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 aria-disabled:cursor-default aria-disabled:opacity-60 aria-disabled:active:scale-100 motion-reduce:transform-none [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:px-3 [@media(pointer:coarse)]:text-sm [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-x-2 [@media(pointer:coarse)]:after:-inset-y-1 [@media(pointer:coarse)]:after:content-['']"
			@click="onAction"
		>
			<span v-if="pending" class="lucide-loader-circle size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
			<span>{{ actionLabel }}</span>
		</button>
	</div>
</template>
