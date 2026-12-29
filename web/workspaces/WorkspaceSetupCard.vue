<script setup lang="ts">
import { Button, LoadingIndicator } from "frappe-ui";
import { computed } from "vue";
import type { SetupStep } from "./onboarding";
import WorkspaceSetupArt from "./WorkspaceSetupArt.vue";

/**
 * One setup step (WorkspaceSetup.vue). Horizontal cards put the action next to the text.
 * Each card has its scene, its title, what it is for, and what
 * does it. As a card, its button is under the text, and its click area covers the whole card,
 * which the hover moves too. `compact`, a row: the scene in a small tile, and the row is the
 * button, named for what it does ("Add instructions"), with the line under the title as its
 * description. Either way, focus shows on the button. `busy` while the files picked from it go
 * up. `dropping` while files are dragged over the setup: a dashed outline over the scene, and
 * the step says "Drop to upload".
 *
 * `untitled`: for an empty section of the workspace page (WorkspaceAbout.vue), whose heading
 * already names the step. A card has no title: the scene, the line and the button. A row puts
 * what it does ("Add instructions") where the title was, and is named for that alone.
 *
 * `filled`: the section has something, which the row opens, so nothing on it says "add".
 */
const props = defineProps<{
	step: SetupStep;
	busy?: boolean;
	dropping?: boolean;
	compact?: boolean;
	horizontal?: boolean;
	untitled?: boolean;
	filled?: boolean;
	artSize?: "sm" | "md" | "card";
}>();
const emit = defineEmits<{ act: [] }>();

const label = computed(() => (props.busy ? "Uploading…" : props.dropping ? "Drop to upload" : props.step.action));
const titleId = computed(() => `workspace-setup-${props.step.key}${props.compact ? "-row" : ""}`);
const descriptionId = computed(() => `${titleId.value}-description`);
const resolvedArtSize = computed<"sm" | "md" | "card">(() => props.artSize ?? (props.compact || props.horizontal ? "md" : "card"));
const smallRow = computed(() => props.compact && resolvedArtSize.value === "sm");
</script>

<template>
	<article
		class="group relative flex border border-outline-gray-1 bg-surface-base dark:border-outline-gray-2"
		:class="
			smallRow
				? 'items-center gap-2.5 rounded-4 p-1.5 pe-2.5 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 has-[button:active]:bg-surface-gray-2 has-[button:active]:duration-0 motion-reduce:transition-none max-sm:-mx-2 max-sm:min-h-11 max-sm:border-0 max-sm:bg-transparent max-sm:px-2 max-sm:py-1.5'
				: compact || horizontal
					? 'items-center gap-3 rounded-5 p-2 pe-3 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 has-[button:active]:bg-surface-gray-2 has-[button:active]:duration-0 motion-reduce:transition-none max-sm:-mx-2 max-sm:min-h-11 max-sm:gap-2.5 max-sm:rounded-4 max-sm:border-0 max-sm:bg-transparent max-sm:px-2 max-sm:py-1.5'
					: 'flex-col rounded-6 p-2 shadow-sm transition-[transform,border-color] duration-[120ms] ease-out-strong can-hover:hover:border-outline-gray-2 has-[button:active]:scale-[0.99] motion-reduce:transition-none'
		"
		:aria-labelledby="untitled ? undefined : titleId"
		data-slot="workspace-setup-step"
		:data-step="step.key"
		:data-layout="compact ? 'row' : 'card'"
	>
		<span
			v-if="compact"
			class="flex size-5 shrink-0 items-center justify-center text-ink-gray-6 sm:hidden"
			:class="{ 'self-start pt-0.5': !untitled || busy || dropping }"
			aria-hidden="true"
		>
			<span class="size-4" :class="filled ? 'lucide-files' : 'lucide-plus'" />
		</span>
		<div class="relative shrink-0" :class="{ 'max-sm:hidden': compact }">
			<WorkspaceSetupArt :kind="step.key" :size="resolvedArtSize" :filled="filled" />
			<Transition
				enter-from-class="opacity-0"
				enter-active-class="transition-opacity duration-[120ms] ease-out-strong motion-reduce:transition-none"
				leave-to-class="opacity-0"
				leave-active-class="transition-opacity duration-[120ms] ease-out-strong motion-reduce:transition-none"
			>
				<div
					v-if="dropping"
					class="pointer-events-none absolute inset-0 flex items-center justify-center rounded-4 border border-dashed border-outline-gray-4 bg-surface-gray-2 text-ink-gray-7"
					data-slot="document-drop"
					aria-hidden="true"
				>
					<span class="lucide-upload" :class="compact ? 'size-4' : 'size-5'" />
				</div>
			</Transition>
		</div>

		<template v-if="compact || horizontal">
			<div class="min-w-0 flex-1">
				<h3 v-if="!untitled" :id="titleId" :class="smallRow ? 'text-sm font-medium text-ink-gray-9' : 'text-base font-medium text-ink-gray-9'">{{ step.title }}</h3>
				<p
					v-else
					:class="[
						smallRow ? 'text-sm font-medium text-ink-gray-9 max-sm:text-base' : 'text-base font-medium text-ink-gray-9',
						{ 'max-sm:font-normal max-sm:text-ink-gray-7': compact },
					]"
				>
					{{ step.action }}
				</p>
				<!-- On a phone an empty section is its heading and one row: the line under it is read, not shown, until something happens. -->
				<p
					:id="descriptionId"
					class="mt-0.5 text-pretty text-ink-gray-6"
					:class="[smallRow ? 'text-xs' : 'text-p-sm max-sm:text-xs', { 'max-sm:sr-only': compact && untitled && !busy && !dropping }]"
				>
					{{ busy || dropping ? label : step.description }}
				</p>
			</div>
			<Button
				v-if="!compact"
				variant="ghost"
				icon-right="lucide-chevron-right"
				:label="label"
				:loading="busy"
				class="shrink-0 !text-ink-gray-7 after:absolute after:inset-0 after:rounded-6 after:content-['']"
				@click="emit('act')"
			/>
			<template v-else>
				<LoadingIndicator v-if="busy" class="size-4 shrink-0 text-ink-gray-5" />
				<span v-else class="lucide-chevron-right size-4 shrink-0 text-ink-gray-4 max-sm:hidden" aria-hidden="true" />
				<!-- Over the whole row: the row is the button. -->
				<button
					type="button"
					class="absolute inset-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
					:class="smallRow ? 'rounded-4' : 'rounded-5'"
					:aria-label="untitled ? step.action : `${step.title}: ${step.action}`"
					:aria-describedby="descriptionId"
					:disabled="busy"
					@click="emit('act')"
				/>
			</template>
		</template>
		<div v-else class="flex flex-1 flex-col px-2 pb-2 pt-3">
			<h3 v-if="!untitled" :id="titleId" class="text-base font-medium text-ink-gray-9">{{ step.title }}</h3>
			<p class="text-pretty text-p-sm text-ink-gray-6" :class="{ 'mt-1': !untitled }">{{ step.description }}</p>
			<div class="mt-auto pt-4">
				<!-- Its click area stretches over the card (the card is `relative`, the button is not). -->
				<Button :label="label" :loading="busy" class="after:absolute after:inset-0 after:rounded-6 after:content-['']" @click="emit('act')" />
			</div>
		</div>
	</article>
</template>
