<script setup lang="ts">
import { computed } from "vue";
import type { SetupStepKey } from "./onboarding";

export type EmptyArtKind = SetupStepKey | "chats";

/**
 * Monochromatic empty-state tiles drawn with semantic gray tokens so they follow light and
 * dark mode cleanly. On row hover (the `pose:` variant) each scene subtly moves toward its
 * action. `filled`: a folder that holds the files, whose sheets rise on hover.
 */
const props = withDefaults(defineProps<{ kind: EmptyArtKind; size?: "sm" | "md"; filled?: boolean }>(), { size: "md" });

const MOVE = "transition-transform duration-300 ease-out-strong motion-reduce:transition-none";
const PAPER = "bg-surface-base ring-1 ring-outline-gray-1 dark:bg-surface-gray-3 dark:ring-outline-gray-3";
const LINE = "h-1.5 rounded-full bg-surface-gray-5 dark:bg-surface-gray-6";
const DASHED = "border-2 border-outline-gray-4 text-ink-gray-6 dark:border-outline-gray-5 dark:text-ink-gray-7";

const TILE_SCALE: Record<EmptyArtKind, { sm: string; md: string }> = {
	instructions: { sm: "scale-[0.36]", md: "scale-[0.42]" },
	documents: { sm: "scale-[0.38]", md: "scale-[0.44]" },
	connectors: { sm: "scale-[0.32]", md: "scale-[0.38]" },
	dashboards: { sm: "scale-[0.34]", md: "scale-[0.40]" },
	chats: { sm: "scale-[0.34]", md: "scale-[0.40]" },
};

const containerClass = computed(() => (props.size === "sm" ? "size-12" : "size-14"));
const scaleClass = computed(() => TILE_SCALE[props.kind][props.size]);
</script>

<template>
	<div class="relative isolate shrink-0 overflow-hidden rounded-4 bg-surface-gray-1 ring-1 ring-inset ring-outline-gray-1" :class="containerClass" aria-hidden="true">
		<div class="absolute left-1/2 top-1/2 flex h-32 w-[200px] -translate-x-1/2 -translate-y-1/2 items-center justify-center" :class="scaleClass">
			<div v-if="kind === 'instructions'" class="relative">
				<div :class="[MOVE, PAPER, 'relative flex h-[5.75rem] w-[5.5rem] flex-col gap-1.5 rounded-4 p-2.5 shadow-lg pose:-translate-y-1 pose:rotate-1']">
					<div class="flex items-center gap-1">
						<span class="h-2 w-9 rounded-full bg-surface-gray-6 dark:bg-surface-gray-7" />
					</div>
					<span :class="[LINE, 'mt-0.5 w-full']" />
					<span :class="[LINE, 'w-11/12']" />
					<span :class="[LINE, 'w-full']" />
					<span :class="[MOVE, LINE, 'w-full origin-left scale-x-[0.35] pose:scale-x-[0.8]']" />
				</div>
				<span
					:class="[
						MOVE,
						'absolute -bottom-2 -right-4 flex size-8 items-center justify-center rounded-full bg-surface-base text-ink-gray-7 shadow-md ring-1 ring-outline-gray-1 dark:bg-surface-gray-4 dark:text-ink-gray-8 dark:ring-outline-gray-4 pose:-translate-x-3 pose:-rotate-12',
					]"
				>
					<span class="lucide-pencil size-3.5" />
				</span>
			</div>

			<svg v-else-if="kind === 'documents' && filled" viewBox="0 0 140 140" class="size-[126px] shrink-0" stroke-width="1.6" stroke-linejoin="round">
				<path
					d="M20 100V42Q20 33 29 33H53Q58 33 61 37L66 43H111Q120 43 120 52V100Z"
					class="fill-surface-gray-5 [stroke:var(--outline-gray-3)] dark:fill-surface-gray-5 dark:[stroke:var(--outline-gray-4)]"
				/>
				<g :class="[MOVE, 'origin-bottom -rotate-[8deg] [transform-box:fill-box] pose:-translate-y-1 pose:-rotate-[14deg]']">
					<rect x="33" y="28" width="42" height="62" rx="5" class="fill-surface-base [stroke:var(--outline-gray-2)] dark:fill-surface-gray-3 dark:[stroke:var(--outline-gray-4)]" />
					<rect x="40" y="38" width="26" height="6" rx="3" class="fill-surface-gray-5 dark:fill-surface-gray-6" />
				</g>
				<g :class="[MOVE, 'origin-bottom rotate-[6deg] [transform-box:fill-box] pose:-translate-y-2.5 pose:rotate-[10deg]']">
					<rect x="60" y="20" width="46" height="70" rx="5" class="fill-surface-base [stroke:var(--outline-gray-2)] dark:fill-surface-gray-3 dark:[stroke:var(--outline-gray-4)]" />
					<g class="fill-surface-gray-5 dark:fill-surface-gray-6">
						<rect x="68" y="31" width="30" height="6" rx="3" />
						<rect x="68" y="43" width="20" height="6" rx="3" />
					</g>
				</g>
				<path
					d="M16 70Q15 60 25 60H115Q125 60 124 70L120 104Q119 113 110 113H30Q21 113 20 104Z"
					:class="[
						MOVE,
						'origin-bottom fill-surface-gray-4 [stroke:var(--outline-gray-3)] [transform-box:fill-box] dark:fill-surface-gray-4 dark:[stroke:var(--outline-gray-5)] pose:scale-y-90',
					]"
				/>
			</svg>

			<div v-else-if="kind === 'documents'" class="flex items-end">
				<div class="relative h-[4.5rem] w-12">
					<div :class="[MOVE, PAPER, 'absolute bottom-0 left-0 z-10 flex h-[4.25rem] w-12 flex-col gap-1 rounded-3 p-1.5 shadow-sm']">
						<span :class="[LINE, 'mt-0.5 w-full']" />
						<span :class="[LINE, 'w-3/4']" />
						<span :class="[LINE, 'w-full']" />
						<span :class="[LINE, 'w-1/2']" />
					</div>
				</div>
				<div
					class="ms-[18px] flex h-[4.25rem] w-10 items-center justify-center rounded-3 border-dashed transition-[border-color,color,transform] duration-300 ease-out-strong pose:-translate-y-1"
					:class="DASHED"
				>
					<span class="lucide-plus size-6" />
				</div>
			</div>

			<div v-else-if="kind === 'connectors'" class="flex items-center">
				<div :class="[MOVE, PAPER, 'relative flex size-[3.25rem] items-center justify-center rounded-4 shadow-lg pose:-translate-y-1 pose:rotate-[2deg]']">
					<span class="lucide-plug size-6 text-ink-gray-7 dark:text-ink-gray-8" />
				</div>
				<div class="mx-1 flex items-center">
					<span class="h-[3px] w-3.5 rounded-full bg-surface-gray-5 dark:bg-surface-gray-6" />
				</div>
				<div
					class="flex size-[3.25rem] items-center justify-center rounded-4 border-dashed transition-[border-color,color,transform] duration-300 ease-out-strong pose:-translate-x-0.5 pose:-translate-y-1"
					:class="DASHED"
				>
					<span class="lucide-plus size-6" />
				</div>
			</div>

			<div v-else-if="kind === 'dashboards'" :class="[PAPER, 'grid grid-cols-[29px_42px] grid-rows-[25px_34px] gap-[7px] rounded-4 p-2.5 shadow-lg']">
				<span class="rounded-2 bg-surface-gray-6 dark:bg-surface-gray-7" />
				<span class="rounded-2 bg-surface-gray-4 dark:bg-surface-gray-5" />
				<span class="rounded-2 bg-surface-gray-4 dark:bg-surface-gray-5" />
				<div class="flex origin-bottom items-end justify-between transition-transform duration-200 ease-out-strong pose:scale-y-[1.17] motion-reduce:transition-none">
					<span v-for="height in ['h-[13px]', 'h-[25px]', 'h-[19px]']" :key="height" :class="height" class="w-2.5 rounded-t-2 bg-surface-gray-5 dark:bg-surface-gray-6" />
				</div>
			</div>

			<svg v-else viewBox="0 0 140 140" class="size-[140px] shrink-0" stroke-width="1.6" stroke-linejoin="round">
				<path
					d="M36 28H81Q96 28 96 43V65Q96 80 81 80H44L25 90Q22 91 22 87V43Q22 28 36 28Z"
					class="fill-surface-gray-4 [stroke:var(--outline-gray-2)] dark:fill-surface-gray-5 dark:[stroke:var(--outline-gray-4)]"
				/>
				<g class="fill-surface-gray-5 dark:fill-surface-gray-6">
					<rect x="34" y="41" width="46" height="6" rx="3" />
					<rect x="34" y="54" width="27" height="6" rx="3" />
				</g>
				<path
					d="M61 61H104Q118 61 118 75V112Q118 116 114 114L98 105H61Q47 105 47 91V75Q47 61 61 61Z"
					class="fill-surface-base [stroke:var(--outline-gray-1)] drop-shadow-sm dark:fill-surface-gray-3 dark:[stroke:var(--outline-gray-3)]"
				/>
				<circle v-for="x in [68.5, 82.5, 96.5]" :key="x" :cx="x" cy="83" r="4.4" class="fill-surface-gray-6 dark:fill-surface-gray-7" />
			</svg>
		</div>
	</div>
</template>
