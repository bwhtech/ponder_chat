<script setup lang="ts">
import { LoadingIndicator } from "frappe-ui";
import { computed } from "vue";
import type { SetupStep } from "./onboarding";
import WorkspaceSetupArt from "./WorkspaceSetupArt.vue";

/**
 * Compact action row for an empty (or browseable) section of the workspace page
 * (WorkspaceAbout.vue, WorkspaceDashboards.vue): the scene tile on the left, the action and
 * description in the middle, and a full-row button overlay. `busy` while picked files upload;
 * `dropping` while files are dragged over; `filled` when the row opens existing items.
 */
const props = withDefaults(
	defineProps<{
		step: SetupStep;
		busy?: boolean;
		dropping?: boolean;
		filled?: boolean;
		artSize?: "sm" | "md";
	}>(),
	{ artSize: "md" },
);
const emit = defineEmits<{ act: [] }>();

const label = computed(() => (props.busy ? "Uploading…" : props.dropping ? "Drop to upload" : props.step.action));
const descriptionId = computed(() => `workspace-setup-${props.step.key}-row-description`);
const smallRow = computed(() => props.artSize === "sm");
</script>

<template>
	<article
		class="group relative flex items-center border border-outline-gray-1 bg-surface-base transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 has-[button:active]:bg-surface-gray-2 has-[button:active]:duration-0 motion-reduce:transition-none dark:border-outline-gray-2 max-sm:-mx-2 max-sm:min-h-11 max-sm:border-0 max-sm:bg-transparent max-sm:px-2 max-sm:py-1.5"
		:class="smallRow ? 'gap-2.5 rounded-4 p-1.5 pe-2.5' : 'gap-3 rounded-5 p-2 pe-3 max-sm:gap-2.5 max-sm:rounded-4'"
		data-slot="workspace-setup-step"
		:data-step="step.key"
		data-layout="row"
	>
		<span class="flex size-5 shrink-0 items-center justify-center text-ink-gray-6 sm:hidden" :class="{ 'self-start pt-0.5': busy || dropping }" aria-hidden="true">
			<span class="size-4" :class="filled ? 'lucide-files' : 'lucide-plus'" />
		</span>
		<div class="relative shrink-0 max-sm:hidden">
			<WorkspaceSetupArt :kind="step.key" :size="artSize" :filled="filled" />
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
					<span class="lucide-upload size-4" />
				</div>
			</Transition>
		</div>

		<div class="min-w-0 flex-1">
			<p class="font-medium text-ink-gray-9 max-sm:font-normal max-sm:text-ink-gray-7" :class="smallRow ? 'text-sm max-sm:text-base' : 'text-base'">
				{{ step.action }}
			</p>
			<!-- On a phone an empty section is its heading and one row: the line under it is read, not shown, until something happens. -->
			<p :id="descriptionId" class="mt-0.5 text-pretty text-ink-gray-6" :class="[smallRow ? 'text-xs' : 'text-p-sm max-sm:text-xs', { 'max-sm:sr-only': !busy && !dropping }]">
				{{ busy || dropping ? label : step.description }}
			</p>
		</div>
		<LoadingIndicator v-if="busy" class="size-4 shrink-0 text-ink-gray-5" />
		<span v-else class="lucide-chevron-right size-4 shrink-0 text-ink-gray-4 max-sm:hidden" aria-hidden="true" />
		<!-- Over the whole row: the row is the button. -->
		<button
			type="button"
			class="absolute inset-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
			:class="smallRow ? 'rounded-4' : 'rounded-5'"
			:aria-label="step.action"
			:aria-describedby="descriptionId"
			:disabled="busy"
			@click="emit('act')"
		/>
	</article>
</template>
