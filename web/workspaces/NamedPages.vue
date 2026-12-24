<script setup lang="ts">
import type { UIMessage } from "ai";
import { computed } from "vue";
import { namedPages } from "./named-pages";
import SourceCitations from "./SourceCitations.vue";

/** Chips for the pages of Sources that a finished reply names in its own text (named-pages.ts). */
const props = defineProps<{ message: UIMessage; workspaceId: string }>();
const documents = computed(() => namedPages(props.message));
</script>

<template>
	<SourceCitations v-if="documents.length" :documents="documents" :workspace-id="workspaceId" />
</template>
