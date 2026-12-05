<script setup lang="ts">
import { Tooltip } from "frappe-ui";
import type { Rating } from "./reply-feedback";

/**
 * Thumbs up / thumbs down controls beside Copy in a reply's action row (ChatView.vue).
 * On older replies (`quiet`), unvoted buttons fade in on hover/focus like Copy, while a
 * chosen vote stays visibly anchored in place without shifting the row.
 */
defineProps<{ rating?: Rating; quiet?: boolean }>();
const emit = defineEmits<{ vote: [rating: Rating] }>();

const quietClass =
	"opacity-50 transition-[opacity,color,background-color] duration-150 ease-out-strong focus-visible:opacity-100 group-hover/message:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100";
const visibleClass = "transition-[opacity,color,background-color] duration-150 ease-out-strong motion-reduce:transition-none";
const baseClass =
	"relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-4 after:absolute after:inset-0 after:content-[''] active:bg-surface-gray-4 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-gray-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-gray-8 [@media(pointer:coarse)]:after:-inset-2";
</script>

<template>
	<Tooltip :text="rating === 'up' ? 'Remove good response' : 'Good response'">
		<button
			type="button"
			data-slot="feedback-up"
			:data-state="rating === 'up' ? 'active' : 'inactive'"
			aria-label="Good response"
			:aria-pressed="rating === 'up'"
			:class="[baseClass, rating === 'up' ? 'text-ink-gray-9' : 'text-ink-gray-5', quiet && rating !== 'up' ? quietClass : visibleClass]"
			@click="emit('vote', 'up')"
		>
			<svg data-slot="feedback-icon" viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<!-- Cuff + hand separated so the filled state keeps a crisp SF-Symbols-like seam. -->
				<path
					data-slot="feedback-fill"
					d="M2 12a2 2 0 0 1 2-2h1.5v12H4a2 2 0 0 1-2-2v-8Z"
					fill="currentColor"
					:fill-opacity="rating === 'up' ? 1 : 0"
				/>
				<path
					data-slot="feedback-fill"
					d="M8 10v12h9.5a2 2 0 0 0 1.92-1.44l2.33-8A2 2 0 0 0 19.83 10H14l1-4.12A3.13 3.13 0 0 0 12 2L9.55 6.89A2 2 0 0 1 8 8.05V10Z"
					fill="currentColor"
					:fill-opacity="rating === 'up' ? 1 : 0"
				/>
			</svg>
		</button>
	</Tooltip>
	<Tooltip :text="rating === 'down' ? 'Remove bad response' : 'Bad response'">
		<button
			type="button"
			data-slot="feedback-down"
			:data-state="rating === 'down' ? 'active' : 'inactive'"
			aria-label="Bad response"
			:aria-pressed="rating === 'down'"
			:class="[baseClass, rating === 'down' ? 'text-ink-gray-9' : 'text-ink-gray-5', quiet && rating !== 'down' ? quietClass : visibleClass]"
			@click="emit('vote', 'down')"
		>
			<svg data-slot="feedback-icon" viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path
					data-slot="feedback-fill"
					d="M22 12a2 2 0 0 1-2 2h-1.5V2H20a2 2 0 0 1 2 2v8Z"
					fill="currentColor"
					:fill-opacity="rating === 'down' ? 1 : 0"
				/>
				<path
					data-slot="feedback-fill"
					d="M16 14V2H6.5a2 2 0 0 0-1.92 1.44l-2.33 8A2 2 0 0 0 4.17 14H10l-1 4.12A3.13 3.13 0 0 0 12 22l2.45-4.89A2 2 0 0 1 16 15.95V14Z"
					fill="currentColor"
					:fill-opacity="rating === 'down' ? 1 : 0"
				/>
			</svg>
		</button>
	</Tooltip>
</template>
