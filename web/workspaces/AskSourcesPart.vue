<script setup lang="ts">
import { HoverCard } from "frappe-ui";
import { computed, ref } from "vue";
import { getToolName, Response, Tool, ToolContent, ToolHeader, type ToolMessagePart } from "frappe-ui-ai-elements";
import { viewCitedPage } from "../side-panel/panel";
import { type Citation, type CitedPlace, citedDocuments, type KeyPage } from "./cited-places";

/**
 * An answer from the workspace's Sources (ask_sources: server/workspaces/documents/source-tools.ts).
 * RAG Max writes it and checks each quote against its page, so it is the reply itself, shown as
 * it is: the text, then the pages it cites, as one line for each document with a chip for each
 * page (cited-places.ts). The page that holds the answer comes first and is tinted. Hovering a
 * chip shows its quotes; a click opens the page in the side panel, with each quote the answer
 * takes from it marked (SourcePage.vue).
 *
 * While it is made, the part holds what there is so far (`draft`): the text as it is written,
 * not yet checked, and then the answer with its quotes checked, while RAG Max reads the cited
 * pages a second time. That read takes several seconds and seldom changes the answer, so the
 * answer and its citations show at once, with a line that says the read still runs. An answer
 * that Sources do not hold is one line, and the reply's own text follows it.
 */
type Answer = {
	found: boolean;
	text: string;
	claims: { text: string; citations: Citation[] }[];
	keyPages?: KeyPage[] | null;
	missing: string[];
	correctedFrom: string | null;
	workspaceId: string;
};
type Draft = { draft?: { text?: string; stage?: string; answer?: Answer } };

const props = defineProps<{ part: ToolMessagePart; streaming?: boolean }>();

const output = computed(() => (props.part.state === "output-available" ? (props.part.output as Answer | Draft | undefined) : undefined));
/** The output so far, while RAG Max still writes: the reply's stream marks it as not final (server/workflow/reply-chunks.ts). */
const writing = computed(() => props.part.state === "output-available" && Boolean((props.part as { preliminary?: boolean }).preliminary));
const draft = computed(() => (writing.value ? ((output.value as Draft | undefined)?.draft ?? {}) : null));
/** The final answer, or the checked one while the second read runs. */
const answer = computed(() => (writing.value ? (draft.value?.answer ?? null) : output.value && "found" in output.value ? output.value : null));
const question = computed(() => String((props.part.input as { question?: string } | undefined)?.question ?? "").trim());
const documents = computed(() => citedDocuments(answer.value?.claims ?? [], answer.value?.keyPages ?? null));
/** Quotes a chip's card shows; the page itself has them all. */
const CARD_QUOTES = 3;

/**
 * The chip whose card is open: one at a time. Focus also opens a card, so a chip that was
 * clicked would keep its card open while the pointer moves on to the next one. A clicked chip's
 * card stays shut until the pointer leaves it: the page shows its quotes, and the hover delay
 * may run out after the click.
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
	if (!answer.value) return;
	viewCitedPage({ workspaceId: answer.value.workspaceId, sourceId: place.sourceId, sourceName: place.sourceName, page: place.page, quotes: place.quotes });
}
</script>

<template>
	<!-- The checked answer: the reply itself. -->
	<section v-if="answer?.found" class="space-y-3" data-slot="source-answer" :data-checking="writing || undefined" aria-label="Answer from Sources">
		<Response :content="answer.text" />
		<p v-if="writing" class="flex items-center gap-1.5 text-p-sm text-ink-gray-6" data-slot="source-answer-checking">
			<span class="lucide-loader-circle size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />Reading the cited pages once more…
		</p>
		<p v-else-if="answer.correctedFrom" class="text-p-sm text-ink-gray-6" data-slot="source-answer-corrected">Corrected after a second read of the page.</p>
		<div v-if="documents.length" class="space-y-2.5 border-t border-outline-gray-1 pt-3" data-slot="source-citations" role="group" aria-label="Sources of this answer">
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
									@pointerleave="clicked === place.key && (clicked = null)"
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
	</section>

	<!-- The text so far, before its quotes are checked. -->
	<section v-else-if="draft?.text" class="space-y-2" data-slot="source-answer" data-writing aria-busy="true" aria-label="Answer from Sources">
		<Response :content="draft.text" parse-incomplete :streaming="writing" />
		<p class="flex items-center gap-1.5 text-p-sm text-ink-gray-6">
			<span class="lucide-loader-circle size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />Checking the quotes…
		</p>
	</section>

	<p v-else-if="part.state === 'output-error'" class="text-p-sm text-ink-gray-6">Couldn’t get an answer from Sources.</p>

	<!-- Before any text, or an answer that Sources do not hold. -->
	<Tool v-else>
		<ToolHeader
			:state="writing ? 'input-available' : part.state"
			:tool-name="getToolName(part)"
			:title="answer ? 'Not in Sources' : 'Searching Sources'"
			icon="lucide-file-search"
			:streaming="streaming"
		/>
		<ToolContent>
			<p v-if="question" class="text-p-sm text-ink-gray-6">{{ question }}</p>
			<p v-if="answer?.missing.length" class="text-p-sm text-ink-gray-6">Looked for: {{ answer.missing.join("; ") }}</p>
		</ToolContent>
	</Tool>
</template>
