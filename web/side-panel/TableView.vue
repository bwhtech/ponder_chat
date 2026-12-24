<script setup lang="ts">
import TablePlaceholder from "./TablePlaceholder.vue";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { delimiterFor, isNumericColumn, parseDelimited, type ParsedTable } from "./csv";

/**
 * A CSV or TSV file as a table: the first row is the header and stays in view while
 * the rest scrolls. Plain values only: no formulas, sorting or editing.
 *
 * Rows are windowed at a fixed height so large spreadsheets keep only ~45-60 rows
 * mounted in the DOM while preserving sticky headers and the sticky row-number column.
 */
const props = defineProps<{ url: string; name: string; mediaType: string }>();
const emit = defineEmits<{ rows: [count: number] }>();

/** More rows than this make the page slow; the file can still be downloaded whole. */
const ROW_LIMIT = 2_000;
const ROW_HEIGHT = 33;
const OVERSCAN = 12;
const FALLBACK_VIEWPORT = 800;

const table = shallowRef<ParsedTable | null>(null);
const failed = ref(false);
const scroller = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(FALLBACK_VIEWPORT);

const header = computed(() => table.value?.rows[0] ?? []);
const body = computed(() => table.value?.rows.slice(1) ?? []);
const width = computed(() => Math.max(0, ...(table.value?.rows.map((row) => row.length) ?? [0])));
const numeric = computed(() => Array.from({ length: width.value }, (_, column) => isNumericColumn(body.value.slice(0, 200), column)));

const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - OVERSCAN));
const visibleCount = computed(() => Math.ceil((viewportHeight.value || FALLBACK_VIEWPORT) / ROW_HEIGHT) + OVERSCAN * 2);
const endIndex = computed(() => Math.min(body.value.length, startIndex.value + visibleCount.value));
const visibleRows = computed(() => body.value.slice(startIndex.value, endIndex.value));
const topSpacerHeight = computed(() => startIndex.value * ROW_HEIGHT);
const bottomSpacerHeight = computed(() => Math.max(0, (body.value.length - endIndex.value) * ROW_HEIGHT));

function onScroll(event: Event) {
	const target = event.target as HTMLElement | null;
	if (target) scrollTop.value = target.scrollTop;
}

let resizeObserver: ResizeObserver | undefined;
watch(scroller, (el) => {
	resizeObserver?.disconnect();
	resizeObserver = undefined;
	if (!el) return;
	if (el.clientHeight > 0) viewportHeight.value = el.clientHeight;
	if (typeof ResizeObserver !== "undefined") {
		resizeObserver = new ResizeObserver(() => {
			if (el.clientHeight > 0) viewportHeight.value = el.clientHeight;
		});
		resizeObserver.observe(el);
	}
});

onBeforeUnmount(() => resizeObserver?.disconnect());

onMounted(async () => {
	try {
		const response = await fetch(props.url);
		if (!response.ok) throw new Error(String(response.status));
		table.value = parseDelimited(await response.text(), delimiterFor(props.name, props.mediaType), ROW_LIMIT + 1);
		emit("rows", body.value.length + table.value.more);
	} catch {
		failed.value = true;
	}
});
</script>

<template>
	<div v-if="failed" class="flex flex-col items-center gap-2 px-6 pt-[20vh] text-center">
		<p class="text-base text-ink-gray-7">This file could not be shown.</p>
		<a :href="url" :download="name" class="text-sm-medium text-ink-gray-8 underline underline-offset-2">Download it</a>
	</div>
	<TablePlaceholder v-else-if="!table" />
	<p v-else-if="!table.rows.length" class="px-6 pt-[20vh] text-center text-base text-ink-gray-6">This file is empty.</p>
	<div v-else ref="scroller" data-slot="table-scroller" class="h-full min-w-full overflow-auto overscroll-contain" @scroll.passive="onScroll">
		<table class="w-max min-w-full border-separate border-spacing-0 text-base text-ink-gray-7">
			<thead>
				<tr>
					<th class="sticky left-0 top-0 z-20 w-12 border-b border-r border-outline-gray-2 bg-surface-gray-1" aria-label="Row" />
					<th
						v-for="column in width"
						:key="column"
						class="sticky top-0 z-10 max-w-[20rem] truncate border-b border-r border-outline-gray-2 bg-surface-gray-1 px-3 py-2 text-left text-sm-medium text-ink-gray-8 last:border-r-0"
						:class="{ 'text-right': numeric[column - 1] }"
						:title="header[column - 1]"
					>
						{{ header[column - 1] }}
					</th>
				</tr>
			</thead>
			<tbody>
				<tr v-if="topSpacerHeight > 0" aria-hidden="true" data-slot="table-spacer">
					<td :colspan="width + 1" :style="{ height: `${topSpacerHeight}px`, padding: 0, border: 0 }" />
				</tr>
				<tr v-for="(row, offset) in visibleRows" :key="startIndex + offset" class="h-[33px] hover:bg-surface-gray-1">
					<td class="sticky left-0 border-b border-r border-outline-gray-1 bg-surface-base px-2 py-1.5 text-right text-sm tabular-nums text-ink-gray-4">
						{{ startIndex + offset + 1 }}
					</td>
					<td
						v-for="column in width"
						:key="column"
						class="max-w-[20rem] truncate whitespace-nowrap border-b border-r border-outline-gray-1 px-3 py-1.5 last:border-r-0"
						:class="{ 'text-right tabular-nums': numeric[column - 1] }"
						:title="row[column - 1]"
					>
						{{ row[column - 1] }}
					</td>
				</tr>
				<tr v-if="bottomSpacerHeight > 0" aria-hidden="true" data-slot="table-spacer">
					<td :colspan="width + 1" :style="{ height: `${bottomSpacerHeight}px`, padding: 0, border: 0 }" />
				</tr>
			</tbody>
		</table>
		<p v-if="table.more" class="px-4 py-3 text-sm text-ink-gray-5">
			Showing the first {{ body.length.toLocaleString() }} rows of {{ (body.length + table.more).toLocaleString() }}. Download the file to see them all.
		</p>
	</div>
</template>
