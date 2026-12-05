<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, ref } from "vue";
import { getToolName, Response, Tool, ToolContent, ToolHeader, ToolOutput, type ToolMessagePart } from "frappe-ui-ai-elements";
import { viewCitedPage } from "../side-panel/panel";
import { type Citation, type CitedPlace, citedPlaces, SHOWN_PLACES } from "./cited-places";

/**
 * An answer from the workspace's Sources (ask_sources: server/workspaces/documents/source-tools.ts).
 * RAG Max writes it and checks each quote against its page, so it is the reply itself, shown as
 * it is: the text, then the pages it cites, numbered in the order the answer cites them. The
 * first few show; the rest wait behind "Show more", as an answer can cite a dozen quotes. A
 * page opens in the side panel, with each quote the answer takes from it marked (SourcePage.vue).
 *
 * While it is made, the part holds what there is so far (`draft`): the text as it is written,
 * not yet checked, and then the answer with its quotes checked, while RAG Max reads the cited
 * pages a second time. That read takes several seconds and seldom changes the answer, so the
 * answer and its citations show at once, with a line that says the read still runs. An answer
 * that Sources do not hold is one line, and the reply's own text follows it.
 */
type Answer = { found: boolean; text: string; claims: { text: string; citations: Citation[] }[]; missing: string[]; correctedFrom: string | null; workspaceId: string };
type Draft = { draft?: { text?: string; stage?: string; answer?: Answer } };

const props = defineProps<{ part: ToolMessagePart; streaming?: boolean }>();

const output = computed(() => (props.part.state === "output-available" ? (props.part.output as Answer | Draft | undefined) : undefined));
/** The output so far, while RAG Max still writes: the reply's stream marks it as not final (server/workflow/reply-chunks.ts). */
const writing = computed(() => props.part.state === "output-available" && Boolean((props.part as { preliminary?: boolean }).preliminary));
const draft = computed(() => (writing.value ? ((output.value as Draft | undefined)?.draft ?? {}) : null));
/** The final answer, or the checked one while the second read runs. */
const answer = computed(() => (writing.value ? (draft.value?.answer ?? null) : output.value && "found" in output.value ? output.value : null));
const question = computed(() => String((props.part.input as { question?: string } | undefined)?.question ?? "").trim());
const places = computed(() => citedPlaces(answer.value?.claims ?? []));
const expanded = ref(false);
const shown = computed(() => (expanded.value ? places.value : places.value.slice(0, SHOWN_PLACES)));
const more = computed(() => places.value.length - SHOWN_PLACES);

function open(place: CitedPlace) {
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
		<div v-if="places.length" class="border-t border-outline-gray-1 pt-2" data-slot="source-citations">
			<ol class="space-y-0.5" aria-label="Sources of this answer">
				<li v-for="(place, index) in shown" :key="place.key">
					<button
						type="button"
						class="touch-target group flex w-full items-start gap-2.5 rounded-4 px-2 py-1.5 text-left transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 active:bg-surface-gray-3 motion-reduce:transition-none"
						:title="`${place.sourceName}, page ${place.page}`"
						data-slot="source-citation"
						@click="open(place)"
					>
						<span class="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-xs-medium tabular-nums text-ink-gray-7 can-hover:group-hover:bg-surface-gray-3" aria-hidden="true">{{ index + 1 }}</span>
						<span class="min-w-0 flex-1">
							<span class="flex min-w-0 items-baseline gap-1.5 text-sm">
								<span class="truncate text-ink-gray-8">{{ place.sourceName }}</span>
								<span class="shrink-0 whitespace-nowrap text-ink-gray-6">· page {{ place.page }}</span>
								<span v-if="place.quotes.length > 1" class="ml-auto shrink-0 whitespace-nowrap pl-2 text-xs text-ink-gray-5">{{ place.quotes.length }} quotes</span>
							</span>
							<span v-if="place.quotes.length" class="line-clamp-1 text-p-sm text-ink-gray-6">“{{ place.quotes[0] }}”</span>
							<span v-else-if="place.evidence === 'image'" class="block text-p-sm text-ink-gray-6">Read from the page's picture</span>
						</span>
					</button>
				</li>
			</ol>
			<Button
				v-if="more > 0"
				variant="ghost"
				size="sm"
				class="touch-target mt-0.5"
				:icon-right="expanded ? 'lucide-chevron-up' : 'lucide-chevron-down'"
				:label="expanded ? 'Show fewer' : `Show ${more} more`"
				:aria-expanded="expanded"
				data-slot="source-citations-more"
				@click="expanded = !expanded"
			/>
		</div>
	</section>

	<!-- The text so far, before its quotes are checked. -->
	<section v-else-if="draft?.text" class="space-y-2" data-slot="source-answer" data-writing aria-busy="true" aria-label="Answer from Sources">
		<Response :content="draft.text" parse-incomplete />
		<p class="flex items-center gap-1.5 text-p-sm text-ink-gray-6"><span class="lucide-loader-circle size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />Checking the quotes…</p>
	</section>

	<!-- Before any text, an answer that Sources do not hold, or a failure: one line. -->
	<Tool v-else>
		<ToolHeader
			:state="writing ? 'input-available' : part.state"
			:tool-name="getToolName(part)"
			:title="answer ? 'Not in Sources' : part.state === 'output-error' ? 'Could not ask Sources' : 'Reading Sources…'"
			icon="lucide-file-search"
			:streaming="streaming"
		/>
		<ToolContent>
			<p v-if="question" class="text-p-sm text-ink-gray-6">{{ question }}</p>
			<p v-if="answer?.missing.length" class="text-p-sm text-ink-gray-6">Looked for: {{ answer.missing.join("; ") }}</p>
			<ToolOutput v-if="part.state === 'output-error'" :output="undefined" :error-text="part.errorText" />
		</ToolContent>
	</Tool>
</template>
