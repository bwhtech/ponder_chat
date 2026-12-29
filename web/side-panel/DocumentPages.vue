<script setup lang="ts">
import { Button, Skeleton } from "frappe-ui";
import { onBeforeUnmount, onMounted, ref } from "vue";
import { count } from "../numbers";
import { documentPageImage } from "../workspaces/documents";
import type { DocumentPagesRequest } from "./panel";

/**
 * Every rendered page of a Word or Excel workspace source in one scrolling column, matching
 * PdfPages.vue. Pages request their image from the server only as they come near the viewport,
 * with a small concurrency cap so scrolling through a long document does not flood the server.
 */
const props = defineProps<{ document: DocumentPagesRequest }>();

type Page = { number: number; ratio: number; requested: boolean; loaded: boolean; failed: boolean };

const DEFAULT_RATIO = 1 / 1.414;
const MAX_CONCURRENT_LOADS = 3;

const pages = ref<Page[]>(
	Array.from({ length: Math.max(0, props.document.pages) }, (_, index) => ({
		number: index + 1,
		ratio: DEFAULT_RATIO,
		requested: false,
		loaded: false,
		failed: false,
	})),
);

const elements = new Map<number, HTMLElement>();
const loading = new Set<number>();
const queued = new Set<number>();
const queue: number[] = [];
let firstRatio: number | null = null;
let observer: IntersectionObserver | undefined;
let unmounted = false;

onMounted(() => {
	if (!pages.value.length) return;
	if (typeof IntersectionObserver !== "function") {
		for (const page of pages.value) enqueue(page.number);
		return;
	}
	observer = new IntersectionObserver(onVisible, { rootMargin: "100% 0px" });
	for (const element of elements.values()) observer.observe(element);
});

onBeforeUnmount(() => {
	unmounted = true;
	queue.length = 0;
	queued.clear();
	loading.clear();
	elements.clear();
	observer?.disconnect();
	observer = undefined;
});

function watchPage(element: unknown) {
	if (!(element instanceof HTMLElement)) return;
	const number = Number(element.dataset.page);
	if (number <= 0) return;
	elements.set(number, element);
	observer?.observe(element);
}

function onVisible(entries: IntersectionObserverEntry[]) {
	for (const entry of entries) {
		if (!entry.isIntersecting) continue;
		const target = entry.target as HTMLElement;
		observer?.unobserve(target);
		const number = Number(target.dataset.page);
		const page = pages.value[number - 1];
		if (!page || page.requested || page.loaded || page.failed) continue;
		enqueue(number);
	}
}

function enqueue(number: number) {
	if (loading.has(number) || queued.has(number)) return;
	queued.add(number);
	queue.push(number);
	pump();
}

function pump() {
	while (!unmounted && loading.size < MAX_CONCURRENT_LOADS && queue.length > 0) {
		const number = queue.shift()!;
		queued.delete(number);
		const page = pages.value[number - 1];
		if (!page || page.loaded) continue;
		loading.add(number);
		page.requested = true;
	}
}

function onLoad(number: number, event: Event) {
	loading.delete(number);
	const page = pages.value[number - 1];
	if (page) {
		page.loaded = true;
		page.failed = false;
		const image = event.target;
		if (image instanceof HTMLImageElement && image.naturalWidth > 0 && image.naturalHeight > 0) {
			const ratio = image.naturalWidth / image.naturalHeight;
			page.ratio = ratio;
			if (firstRatio === null) {
				firstRatio = ratio;
				for (const other of pages.value) {
					if (!other.loaded && !other.failed) other.ratio = ratio;
				}
			}
		}
	}
	pump();
}

function onError(number: number) {
	loading.delete(number);
	const page = pages.value[number - 1];
	if (page) {
		page.failed = true;
		page.loaded = false;
	}
	pump();
}

function retryPage(number: number) {
	const page = pages.value[number - 1];
	if (!page) return;
	page.failed = false;
	page.loaded = false;
	page.requested = false;
	enqueue(number);
}
</script>

<template>
	<div data-slot="document-pages" class="flex min-h-full flex-col items-center gap-4 p-3 pb-8 sm:p-6" aria-live="polite">
		<div v-if="!pages.length" class="mt-[20vh] flex flex-col items-center gap-3 text-center">
			<p class="text-base text-ink-gray-7">This document could not load.</p>
			<a :href="document.downloadUrl" :download="document.name" class="touch-target inline-flex items-center text-sm-medium text-ink-gray-8 underline underline-offset-2">
				Download it
			</a>
		</div>
		<figure v-for="page in pages" :key="page.number" :ref="watchPage" :data-page="page.number" class="w-full max-w-[860px]">
			<div
				class="relative w-full overflow-hidden rounded-2 shadow-sm ring-1 ring-black/5 dark:ring-white/10"
				:class="page.loaded ? 'bg-white' : 'bg-surface-gray-2'"
				:style="!page.loaded ? { aspectRatio: page.ratio } : undefined"
			>
				<img
					v-if="page.requested && !page.failed"
					:src="documentPageImage(document.workspaceId, document.documentId, page.number)"
					:alt="`Page ${page.number} of ${document.name}`"
					decoding="async"
					class="block w-full transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
					:class="page.loaded ? 'opacity-100' : 'opacity-0'"
					@load="onLoad(page.number, $event)"
					@error="onError(page.number)"
				/>
				<div v-if="page.failed" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center" data-slot="document-page-error">
					<p class="text-sm text-ink-gray-6">Page {{ count(page.number) }} could not load.</p>
					<div class="flex items-center gap-3 [@media(pointer:coarse)]:gap-4">
						<Button variant="outline" size="sm" label="Try again" class="touch-target" @click="retryPage(page.number)" />
						<a :href="document.downloadUrl" :download="document.name" class="touch-target inline-flex items-center text-sm-medium text-ink-gray-8 underline underline-offset-2">
							Download
						</a>
					</div>
				</div>
				<Skeleton v-else-if="!page.loaded" class="absolute inset-0" />
			</div>
			<figcaption class="mt-1.5 text-center text-xs tabular-nums text-ink-gray-6" data-slot="document-page-label">
				Page {{ count(page.number) }} of {{ count(pages.length) }}
			</figcaption>
		</figure>
	</div>
</template>
