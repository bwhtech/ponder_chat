<script setup lang="ts">
import { computed } from "vue";
import { getToolName, Response, Tool, ToolContent, ToolHeader, type ToolMessagePart } from "frappe-ui-ai-elements";
import { type Citation, citedDocuments, type KeyPage } from "./cited-places";
import SourceCitations from "./SourceCitations.vue";

/**
 * An answer from the workspace's Sources (ask_sources: server/workspaces/documents/source-tools.ts).
 * RAG Max writes it and checks each quote against its page, so it is the reply itself, shown as
 * it is: the text, then the pages it cites (SourceCitations.vue).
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
</script>

<template>
	<!-- The checked answer: the reply itself. -->
	<section v-if="answer?.found" class="space-y-3" data-slot="source-answer" :data-checking="writing || undefined" aria-label="Answer from Sources">
		<Response :content="answer.text" />
		<p v-if="writing" class="flex items-center gap-1.5 text-p-sm text-ink-gray-6" data-slot="source-answer-checking">
			<span class="lucide-loader-circle size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />Reading the cited pages once more…
		</p>
		<p v-else-if="answer.correctedFrom" class="text-p-sm text-ink-gray-6" data-slot="source-answer-corrected">Corrected after a second read of the page.</p>
		<SourceCitations v-if="documents.length" :documents="documents" :workspace-id="answer.workspaceId" />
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
