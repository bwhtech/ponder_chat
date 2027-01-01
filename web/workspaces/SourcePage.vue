<script lang="ts">
type Mark = { x: number; y: number; w: number; h: number };

const MAX_CACHED_MARKS = 200;
const quoteMarksCache = new Map<string, Mark[]>();

function quoteMarkKey(workspaceId: string, sourceId: string, page: number, quote: string) {
	return `${workspaceId}\0${sourceId}\0${page}\0${quote}`;
}

function cachedMarks(key: string) {
	const found = quoteMarksCache.get(key);
	if (!found) return undefined;
	quoteMarksCache.delete(key);
	quoteMarksCache.set(key, found);
	return found;
}

function storeMarks(key: string, value: Mark[]) {
	quoteMarksCache.delete(key);
	quoteMarksCache.set(key, value);
	if (quoteMarksCache.size > MAX_CACHED_MARKS) {
		const oldest = quoteMarksCache.keys().next().value;
		if (oldest !== undefined) quoteMarksCache.delete(oldest);
	}
}
</script>

<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { CitedPage } from "../side-panel/panel";
import { fetchQuoteMarks, sourcePageError, sourcePageImage } from "./documents";

/**
 * A page that an answer from the workspace's Sources cites, in the side panel: the page as a
 * picture, with each quote that the answer takes from it marked where it stands
 * (server/workspaces/routes.ts). The marks are shares of the page's width and height, so they
 * stay in place at any size. A quote that was read from the page's picture, and not from its
 * text, may have no mark.
 *
 * The marks are a highlighter's yellow in both themes: the page is a picture of a light page,
 * also in the dark theme, and a theme colour (dark in the dark theme) would hide the words.
 * When the page and its marks are in, the first mark scrolls into view.
 */
const props = defineProps<{ page: CitedPage }>();

const marks = ref<Mark[]>([]);
const error = ref<string | null>(null);
const loaded = ref(false);
const sheet = ref<HTMLElement | null>(null);

async function loadQuoteMarks(page: CitedPage, quote: string): Promise<Mark[]> {
	const key = quoteMarkKey(page.workspaceId, page.sourceId, page.page, quote);
	const hit = cachedMarks(key);
	if (hit) return hit;
	try {
		const found = await fetchQuoteMarks(page.workspaceId, page.sourceId, page.page, quote);
		storeMarks(key, found);
		return found;
	} catch {
		return [];
	}
}

watch(
	() => props.page,
	async (page) => {
		marks.value = [];
		error.value = null;
		loaded.value = false;
		const found = await Promise.all(page.quotes.map((quote) => loadQuoteMarks(page, quote)));
		// Another citation opened meanwhile.
		if (page !== props.page) return;
		marks.value = found.flat();
		revealFirstMark();
	},
	{ immediate: true },
);

function onLoad() {
	loaded.value = true;
	revealFirstMark();
}

async function onError() {
	const page = props.page;
	error.value = "This page can't be shown.";
	const reason = await sourcePageError(page.workspaceId, page.sourceId, page.page);
	if (page === props.page) error.value = reason;
}

/** Once both the picture (its height) and the marks are in. */
async function revealFirstMark() {
	if (!loaded.value || !marks.value.length) return;
	await nextTick();
	const first = sheet.value?.querySelector<HTMLElement>('[data-slot="quote-mark"]');
	const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	first?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
}
</script>

<template>
	<div class="flex min-h-full flex-col items-center gap-3 p-4 sm:p-6" data-slot="source-page">
		<p v-if="error" class="py-10 text-p-sm text-ink-gray-6">{{ error }}</p>
		<div v-else ref="sheet" class="relative w-full max-w-3xl overflow-hidden rounded-4 bg-surface-white shadow-sm">
			<img
				:src="sourcePageImage(page.workspaceId, page.sourceId, page.page)"
				:alt="`Page ${page.page} of ${page.sourceName}`"
				class="block w-full"
				@load="onLoad"
				@error="onError"
			/>
			<span
				v-for="(mark, index) in marks"
				:key="index"
				class="pointer-events-none absolute rounded-[2px] bg-[rgb(253_224_71/0.55)] mix-blend-multiply"
				:style="{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, width: `${mark.w * 100}%`, height: `${mark.h * 100}%` }"
				data-slot="quote-mark"
				aria-hidden="true"
			/>
		</div>
		<blockquote v-for="(quote, index) in page.quotes" :key="index" class="w-full max-w-3xl border-l-2 border-outline-gray-2 pl-3 text-p-sm text-ink-gray-6">
			“{{ quote }}”
		</blockquote>
	</div>
</template>
