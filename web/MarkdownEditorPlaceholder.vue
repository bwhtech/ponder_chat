<script setup lang="ts">
/**
 * MarkdownEditor.vue's box while CodeMirror's code arrives: the same surface, edge, type and
 * padding, with the text it opens with, so the editor takes its place without a jump. It
 * fills the height its parent gives, as the editor does. `plain` is the editor without line numbers.
 */
defineProps<{ text: string; placeholder: string; plain?: boolean }>();
</script>

<template>
	<div
		class="overflow-hidden whitespace-pre-wrap break-words rounded-4 border py-3 pr-3.5 leading-[1.4]"
		:class="[text ? 'text-ink-gray-8' : 'text-ink-gray-4', plain ? 'max-h-96 min-h-28 border-transparent bg-surface-gray-2 pl-3.5 text-[14px] [@media(pointer:coarse)]:text-[16px]' : 'h-full border-outline-gray-2 bg-surface-gray-1 pl-[2.125rem] font-mono text-[13px]']"
		aria-busy="true"
	>{{ text || placeholder }}</div>
</template>
