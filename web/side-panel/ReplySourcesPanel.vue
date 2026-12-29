<script setup lang="ts">
import type { CitationSource } from "frappe-ui-ai-elements";
import { computed } from "vue";
import SourceCitations from "../workspaces/SourceCitations.vue";
import type { ReplySourcesRequest } from "./panel";

/**
 * What a reply used, in the side panel (reply-sources.ts): the web pages it cites, with the
 * numbers their order in the reply gives them, the other pages its searches found, and the
 * pages of the workspace's documents. A web page opens in a new tab, and a document's page
 * takes the panel's place, with a way back. Each row names the site in full: a title is the
 * page's own words, and only the address says whose page it is.
 */
const props = defineProps<{ request: ReplySourcesRequest }>();

const groups = computed(() => {
	const { cited, found } = props.request.sources;
	return [
		{ key: "cited", title: "Cited in the reply", pages: cited },
		{ key: "found", title: cited.length ? "Also found" : "Found on the web", pages: found },
	].filter((group) => group.pages.length);
});

const site = (page: CitationSource) => new URL(page.url).host;
</script>

<template>
	<div class="space-y-6 px-4 py-4 sm:px-5" data-slot="reply-sources-panel">
		<section v-if="request.workspaceId && request.sources.documents.length" class="space-y-3" aria-label="Documents">
			<h3 class="text-base-semibold text-ink-gray-9">Documents</h3>
			<SourceCitations class="!border-t-0 !pt-0" :documents="request.sources.documents" :workspace-id="request.workspaceId" />
		</section>
		<section v-for="group in groups" :key="group.key" class="space-y-1.5" :aria-label="group.title" :data-group="group.key">
			<h3 class="text-base-semibold text-ink-gray-9">{{ group.title }}</h3>
			<!-- The rows' text starts under the heading: their hover ground reaches past it. -->
			<ol class="-mx-2">
				<li v-for="page in group.pages" :key="page.url">
					<a
						:href="page.url"
						target="_blank"
						rel="noreferrer noopener"
						data-slot="reply-source"
						class="group/source flex min-h-11 items-start gap-3 rounded-4 px-2 py-2.5 transition-colors duration-150 ease-out-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-3 active:bg-surface-gray-3 can-hover:hover:bg-surface-gray-2 motion-reduce:transition-none"
					>
						<span
							v-if="page.number"
							class="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 px-1 text-xs tabular-nums text-ink-gray-7 transition-colors duration-150 ease-out-strong can-hover:group-hover/source:bg-surface-gray-4 motion-reduce:transition-none"
							aria-hidden="true"
							>{{ page.number }}</span
						>
						<span v-else class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true"><span class="lucide-globe size-4 text-ink-gray-4" /></span>
						<span class="min-w-0 flex-1 space-y-0.5">
							<span class="line-clamp-2 text-p-sm font-medium text-ink-gray-8 [overflow-wrap:anywhere]">{{ page.title || site(page) }}</span>
							<span class="block text-p-sm text-ink-gray-6 [overflow-wrap:anywhere]" data-slot="reply-source-site"
								>{{ site(page) }}<span class="sr-only"> (opens in a new tab)</span></span
							>
							<span v-if="page.description" class="line-clamp-2 text-p-sm text-ink-gray-6">{{ page.description }}</span>
						</span>
						<span
							class="lucide-arrow-up-right mt-0.5 size-4 shrink-0 text-ink-gray-4 transition-[color,transform] duration-150 ease-out-strong can-hover:group-hover/source:-translate-y-px can-hover:group-hover/source:translate-x-px can-hover:group-hover/source:text-ink-gray-6 motion-reduce:transform-none motion-reduce:transition-none"
							aria-hidden="true"
						/>
					</a>
				</li>
			</ol>
		</section>
	</div>
</template>
