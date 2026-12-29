<script setup lang="ts">
import { HoverCard } from "frappe-ui";
import { ref } from "vue";
import { viewCitedPage } from "../side-panel/panel";
import type { CitedDocument, CitedPlace } from "./cited-places";

/**
 * The pages of the workspace's Sources that a reply cites, as one line for each document with
 * a chip for each page (cited-places.ts). The page that holds the answer comes first and is
 * tinted. Hovering a chip shows its quotes; a click opens the page in the side panel, with each
 * quote the answer takes from it marked (SourcePage.vue).
 */
const props = defineProps<{ documents: CitedDocument[]; workspaceId: string }>();

/** Quotes a chip's card shows; the page itself has them all. */
const CARD_QUOTES = 3;

/**
 * The chip whose card is open: one at a time. Focus also opens a card, so a chip that was
 * clicked would keep its card open while the pointer moves on to the next one. A clicked chip's
 * card stays shut until the pointer comes back to it: the page shows its quotes, the hover delay
 * may run out after the click, and the panel gives the chip focus again when it closes.
 */
const openCard = ref<string | null>(null);
const clicked = ref<string | null>(null);
function onCardOpen(place: CitedPlace, value: boolean) {
	if (value && clicked.value !== place.key) openCard.value = place.key;
	else if (!value && openCard.value === place.key) openCard.value = null;
}

const quoteCount = (place: CitedPlace) => `${place.quotes.length} ${place.quotes.length === 1 ? "quote" : "quotes"}`;

function open(place: CitedPlace) {
	openCard.value = null;
	clicked.value = place.key;
	viewCitedPage({ workspaceId: props.workspaceId, sourceId: place.sourceId, sourceName: place.sourceName, page: place.page, quotes: place.quotes });
}
</script>

<template>
	<div class="space-y-2.5 border-t border-outline-gray-1 pt-3" data-slot="source-citations" role="group" aria-label="Sources of this answer">
		<div v-for="document in documents" :key="document.sourceId" class="space-y-1.5" data-slot="source-document">
			<p class="flex min-w-0 items-center gap-1.5 text-sm text-ink-gray-6">
				<span class="lucide-file-text size-3.5 shrink-0" aria-hidden="true" />
				<span class="truncate" :title="document.sourceName">{{ document.sourceName }}</span>
			</p>
			<ul class="flex flex-wrap gap-1.5" :aria-label="`Cited pages of ${document.sourceName}`">
				<li v-for="place in document.places" :key="place.key">
					<HoverCard :open="openCard === place.key" :hover-delay="300" :leave-delay="100" :offset="6" side="top" align="start" @update:open="onCardOpen(place, $event)">
						<template #trigger>
							<button
								type="button"
								class="touch-target inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-sm tabular-nums transition-colors duration-150 ease-out-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 motion-reduce:transition-none"
								:class="
									place.main
										? 'bg-surface-amber-2 text-ink-amber-7 can-hover:hover:bg-surface-amber-3'
										: 'bg-surface-gray-2 text-ink-gray-8 can-hover:hover:bg-surface-gray-3 active:bg-surface-gray-4'
								"
								:aria-label="`Page ${place.page} of ${place.sourceName}${place.main ? ', the main page' : ''}${place.quotes.length ? `, ${quoteCount(place)}` : ''}`"
								:data-main="place.main || undefined"
								data-slot="source-citation"
								@click="open(place)"
								@pointerenter="clicked === place.key && (clicked = null)"
							>
								p. {{ place.page }}<span v-if="place.quotes.length > 1" class="opacity-60" aria-hidden="true">· {{ place.quotes.length }}</span>
							</button>
						</template>
						<div class="w-80 max-w-[calc(100vw-2rem)] space-y-2 p-3" data-slot="source-citation-card">
							<p class="text-xs text-ink-gray-5">
								Page {{ place.page }}<template v-if="place.quotes.length"> · {{ quoteCount(place) }}</template
								><template v-if="place.main"> · Main page</template>
							</p>
							<blockquote
								v-for="(quote, index) in place.quotes.slice(0, CARD_QUOTES)"
								:key="index"
								class="line-clamp-3 border-l-2 border-outline-amber-3 pl-2 text-p-sm text-ink-gray-8"
							>
								“{{ quote }}”
							</blockquote>
							<p v-if="!place.quotes.length && place.evidence === 'image'" class="text-p-sm text-ink-gray-7">Read from the page's picture.</p>
							<p class="text-xs text-ink-gray-5">
								<template v-if="place.quotes.length > CARD_QUOTES">{{ place.quotes.length - CARD_QUOTES }} more on the page. </template>Click to open the page.
							</p>
						</div>
					</HoverCard>
				</li>
			</ul>
		</div>
	</div>
</template>
