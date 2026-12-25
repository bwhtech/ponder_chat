<script setup lang="ts">
import { computed } from "vue";
import type { Credits } from "./account";
import { fromNow } from "./dates";
import { credits as creditCount } from "./numbers";

/** Today's credits: what is left, a bar, and when they refill. Compact mode renders a single-row ring in the sidebar. */
const props = withDefaults(defineProps<{ credits: Credits; compact?: boolean }>(), { compact: false });

const RING_R = 6;
const RING_C = 2 * Math.PI * RING_R;

const left = computed(() => Math.max(0, Math.min(1, props.credits.remaining / Math.max(1, props.credits.limit))));
const empty = computed(() => props.credits.remaining <= 0);
const low = computed(() => left.value < 0.2);
const refill = computed(() => `Refills ${fromNow(props.credits.resetsAt)}`);
const showRefill = computed(() => !props.compact || low.value || empty.value);
const ringTone = computed(() => (empty.value ? "text-ink-red-6" : low.value ? "text-ink-amber-6" : "text-ink-gray-6"));
</script>

<template>
	<div
		v-if="compact"
		class="flex min-h-8 items-center gap-2 rounded-4 px-2 py-1 [@media(pointer:coarse)]:min-h-11"
		:title="!showRefill ? refill : undefined"
		role="meter"
		aria-label="Credits left today"
		:aria-valuenow="credits.remaining"
		aria-valuemin="0"
		:aria-valuemax="credits.limit"
		data-slot="credit-meter"
	>
		<svg viewBox="0 0 16 16" class="size-4 shrink-0" :class="ringTone" fill="none" aria-hidden="true">
			<circle cx="8" cy="8" :r="RING_R" stroke="currentColor" stroke-width="1.75" class="opacity-25" />
			<circle
				v-if="!empty"
				cx="8"
				cy="8"
				:r="RING_R"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
				:stroke-dasharray="RING_C"
				:stroke-dashoffset="RING_C * (1 - left)"
				class="origin-center -rotate-90 transition-[stroke-dashoffset] duration-300 ease-out-strong motion-reduce:transition-none"
			/>
		</svg>
		<span class="min-w-0 flex-1 leading-tight">
			<span v-if="empty" class="block truncate text-sm font-medium text-ink-red-6">Out of credits</span>
			<span v-else class="block truncate text-sm tabular-nums">
				<span class="font-medium" :class="low ? 'text-ink-amber-6' : 'text-ink-gray-8'">{{ creditCount(credits.remaining) }}</span>
				<span class="text-ink-gray-6"> / {{ creditCount(credits.limit) }} credits</span>
			</span>
			<span v-if="showRefill" class="mt-0.5 block truncate text-p-xs text-ink-gray-6"
				><slot name="refill">{{ refill }}</slot></span
			>
		</span>
		<span
			class="lucide-chevron-right size-3.5 shrink-0 text-ink-gray-4 opacity-0 transition-opacity duration-150 ease-out-strong group-hover/credits:opacity-100 group-focus-visible/credits:opacity-100 motion-reduce:transition-none"
			aria-hidden="true"
		/>
	</div>
	<div v-else class="flex flex-col gap-1.5 rounded-7 px-2 py-2" data-slot="credit-meter">
		<div class="flex items-baseline justify-between gap-2 text-p-sm">
			<span class="text-ink-gray-6">Credits left</span>
			<span class="tabular-nums text-ink-gray-8">
				<span :class="empty ? 'text-ink-red-6' : low ? 'text-ink-amber-6' : ''">{{ creditCount(credits.remaining) }}</span>
				<span class="text-ink-gray-6"> / {{ creditCount(credits.limit) }}</span>
			</span>
		</div>
		<div
			class="h-1 overflow-hidden rounded-full"
			:class="empty ? 'bg-surface-red-2' : 'bg-surface-gray-3'"
			role="meter"
			aria-label="Credits left today"
			:aria-valuenow="credits.remaining"
			aria-valuemin="0"
			:aria-valuemax="credits.limit"
		>
			<div
				class="h-full w-full rounded-full transition-transform duration-300 ease-out-strong motion-reduce:transition-none"
				:class="low ? 'bg-surface-amber-5' : 'bg-surface-gray-6'"
				:style="{ transform: `translateX(${(left - 1) * 100}%)` }"
			/>
		</div>
		<span class="text-p-xs text-ink-gray-6"><slot name="refill">{{ refill }}</slot></span>
	</div>
</template>
