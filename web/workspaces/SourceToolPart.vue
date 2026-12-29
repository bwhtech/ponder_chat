<script setup lang="ts">
import { computed } from "vue";
import { getToolName, getToolPhase, Tool, ToolContent, ToolHeader, type ToolMessagePart } from "frappe-ui-ai-elements";

/**
 * A search or a read of the workspace's Sources (search_sources, read_pages, list_sources:
 * server/workspaces/documents/source-tools.ts) as one Tool line: what was looked for, and
 * the documents and pages it gave, folded below. Never the passages' text: the reply uses it.
 */
type Passage = { sourceName: string; page: number };
type Output = { passages?: Passage[]; sourceName?: string; pages?: { page: number }[]; sources?: { name: string }[] };

const props = defineProps<{ part: ToolMessagePart; streaming?: boolean }>();
const name = computed(() => getToolName(props.part));
const input = computed(() => (props.part.input ?? {}) as { query?: string; from?: number; to?: number });
const output = computed(() => (props.part.state === "output-available" ? (props.part.output as Output) : undefined));
const phase = computed(() => getToolPhase(props.part.state, { streaming: props.streaming, approved: props.part.approval?.approved }));
const running = computed(() => phase.value === "preparing" || phase.value === "running");

const title = computed(() => {
	if (name.value === "search_sources") return `${running.value ? "Searching" : "Searched"} Sources for “${input.value.query ?? ""}”`;
	if (name.value === "list_sources") return running.value ? "Listing Sources" : "Listed Sources";
	const { from, to } = input.value;
	const pages = from === undefined ? "pages" : to !== undefined && to !== from ? `pages ${from}–${to}` : `page ${from}`;
	return `${running.value ? "Reading" : "Read"} ${pages}${output.value?.sourceName ? ` of ${output.value.sourceName}` : ""}`;
});
/** The pages a search gave, one line for each document: "Handbook.pdf · pages 3, 4". */
const found = computed(() => {
	const byDocument = new Map<string, Set<number>>();
	for (const passage of output.value?.passages ?? []) byDocument.set(passage.sourceName, (byDocument.get(passage.sourceName) ?? new Set()).add(passage.page));
	const lines = [...byDocument].map(([document, pages]) => `${document} · ${pages.size === 1 ? "page" : "pages"} ${[...pages].sort((a, b) => a - b).join(", ")}`);
	return [...lines, ...(output.value?.sources ?? []).map((source) => source.name)];
});
</script>

<template>
	<p v-if="part.state === 'output-error'" class="text-p-sm text-ink-gray-6">
		{{ name === "read_pages" ? "Couldn’t read the requested pages." : name === "list_sources" ? "Couldn’t list Sources." : "Couldn’t search Sources." }}
	</p>
	<Tool v-else>
		<ToolHeader :state="part.state" :tool-name="name" :title="title" :icon="name === 'search_sources' ? 'lucide-file-search' : 'lucide-file-text'" :streaming="streaming" />
		<ToolContent>
			<p v-for="line in found" :key="line" class="truncate text-p-sm text-ink-gray-6">{{ line }}</p>
			<p v-if="name === 'search_sources' && output && !found.length" class="text-p-sm text-ink-gray-6">No passage matched.</p>
		</ToolContent>
	</Tool>
</template>
