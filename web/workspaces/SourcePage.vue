<script setup lang="ts">
import { ref, watch } from "vue";
import type { CitedPage } from "../side-panel/panel";
import { fetchQuoteMarks, sourcePageImage } from "./documents";

/**
 * The page that an answer from the workspace's Sources cites, in the side panel: the page
 * as a picture, with the quote marked where it stands (server/workspaces/routes.ts). The
 * marks are shares of the page's width and height, so they stay in place at any size. A
 * quote that was read from the page's picture, and not from its text, may have no mark.
 */
const props = defineProps<{ page: CitedPage }>();

const marks = ref<{ x: number; y: number; w: number; h: number }[]>([]);
const failed = ref(false);

watch(
	() => props.page,
	async (page) => {
		marks.value = [];
		failed.value = false;
		const found = await fetchQuoteMarks(page.workspaceId, page.sourceId, page.page, page.quote).catch(() => []);
		// Another citation opened meanwhile.
		if (page === props.page) marks.value = found;
	},
	{ immediate: true },
);
</script>

<template>
	<div class="flex min-h-full flex-col items-center gap-3 p-4 sm:p-6" data-slot="source-page">
		<p v-if="failed" class="py-10 text-p-sm text-ink-gray-6">This page can't be shown. The document may have been removed.</p>
		<div v-else class="relative w-full max-w-3xl overflow-hidden rounded-4 bg-surface-white shadow-sm">
			<img :src="sourcePageImage(page.workspaceId, page.sourceId, page.page)" :alt="`Page ${page.page} of ${page.sourceName}`" class="block w-full" @error="failed = true" />
			<span
				v-for="(mark, index) in marks"
				:key="index"
				class="pointer-events-none absolute rounded-[2px] bg-surface-amber-3 mix-blend-multiply"
				:style="{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, width: `${mark.w * 100}%`, height: `${mark.h * 100}%` }"
				data-slot="quote-mark"
				aria-hidden="true"
			/>
		</div>
		<blockquote v-if="page.quote" class="w-full max-w-3xl border-l-2 border-outline-gray-2 pl-3 text-p-sm text-ink-gray-6">“{{ page.quote }}”</blockquote>
	</div>
</template>
