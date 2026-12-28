<script setup lang="ts">
import { computed } from "vue";
import type { Credits } from "./account";
import { fromNow } from "./dates";
import { credits as creditCount } from "./numbers";

/**
 * Today's credits: what is left, a meter, and when they refill. Compact mode renders a
 * static filled-pie gauge with one consistent "<N> credits left" copy shape inside the
 * sidebar's Usage button, switching to an alert icon when empty.
 */
const props = withDefaults(defineProps<{ credits: Credits; compact?: boolean }>(), { compact: false });

const PIE_R = 5.25;
const left = computed(() => Math.max(0, Math.min(1, props.credits.remaining / Math.max(1, props.credits.limit))));
const empty = computed(() => props.credits.remaining <= 0);
const low = computed(() => left.value < 0.2);
const refill = computed(() => `Refills ${fromNow(props.credits.resetsAt)}`);
const showRefill = computed(() => !props.compact || low.value || empty.value);
const gaugeTone = computed(() => (low.value ? "text-ink-amber-6" : "text-ink-gray-7"));
const remainingUnit = computed(() => (props.credits.remaining === 1 ? " credit left" : " credits left"));

/** Clockwise filled pie sector starting at 12 o'clock, or empty when full (drawn as a circle). */
const piePath = computed(() => {
	const fraction = left.value;
	if (fraction <= 0 || fraction >= 0.999) return "";
	const angle = fraction * Math.PI * 2 - Math.PI / 2;
	const x = 8 + PIE_R * Math.cos(angle);
	const y = 8 + PIE_R * Math.sin(angle);
	const largeArc = fraction > 0.5 ? 1 : 0;
	return `M 8 8 L 8 ${8 - PIE_R} A ${PIE_R} ${PIE_R} 0 ${largeArc} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`;
});
</script>

<template>
	<div
		v-if="compact"
		class="flex min-h-8 gap-2 rounded-4 ps-2 pe-0 [@media(pointer:coarse)]:min-h-11"
		:class="showRefill ? 'items-start py-1.5' : 'items-center py-1'"
		:title="!showRefill ? refill : undefined"
		data-slot="credit-meter"
	>
		<span v-if="empty" class="lucide-circle-alert size-4 shrink-0 text-ink-red-6" :class="{ 'mt-0.5': showRefill }" aria-hidden="true" />
		<svg v-else viewBox="0 0 16 16" class="size-4 shrink-0" :class="[gaugeTone, { 'mt-0.5': showRefill }]" fill="none" aria-hidden="true">
			<circle cx="8" cy="8" r="6.75" fill="var(--surface-gray-2)" stroke="var(--outline-gray-3)" stroke-width="1" />
			<circle v-if="left >= 0.999" cx="8" cy="8" :r="PIE_R" fill="currentColor" />
			<path v-else-if="piePath" :d="piePath" fill="currentColor" />
		</svg>
		<span class="min-w-0 flex-1 leading-tight">
			<span v-if="empty" class="block truncate text-sm font-medium text-ink-red-6 [@media(pointer:coarse)]:text-[15px]">Out of credits</span>
			<span v-else class="block truncate text-sm tabular-nums [@media(pointer:coarse)]:text-[15px]">
				<span class="font-medium" :class="low ? 'text-ink-gray-9' : 'text-ink-gray-8'">{{ creditCount(credits.remaining) }}</span>
				<span class="text-ink-gray-6">{{ remainingUnit }}</span>
			</span>
			<span v-if="showRefill" class="mt-0.5 block truncate text-p-xs text-ink-gray-6"
				><slot name="refill">{{ refill }}</slot></span
			>
		</span>
		<span class="flex w-7 shrink-0 items-center justify-center self-center [@media(pointer:coarse)]:w-11" aria-hidden="true">
			<span
				class="lucide-chevron-right size-3.5 text-ink-gray-5 opacity-55 transition-[opacity,transform] duration-150 ease-out-strong group-hover/credits:translate-x-0.5 group-hover/credits:opacity-100 group-focus-visible/credits:opacity-100 dark:text-ink-gray-6 [@media(pointer:coarse)]:opacity-75 motion-reduce:transform-none motion-reduce:transition-opacity"
			/>
		</span>
	</div>
	<div v-else class="flex flex-col gap-1.5 rounded-7 px-2 py-2" data-slot="credit-meter">
		<div class="flex items-baseline justify-between gap-2 text-p-sm">
			<span class="text-ink-gray-6">Credits left</span>
			<span class="tabular-nums text-ink-gray-8">
				<span :class="empty ? 'text-ink-red-6' : low ? 'font-medium text-ink-gray-9' : ''">{{ creditCount(credits.remaining) }}</span>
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
		<span class="text-p-xs text-ink-gray-6"
			><slot name="refill">{{ refill }}</slot></span
		>
	</div>
</template>
