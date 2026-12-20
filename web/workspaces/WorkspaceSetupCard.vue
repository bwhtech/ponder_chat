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
 */
const props = defineProps<{ step: SetupStep; busy?: boolean; dropping?: boolean; compact?: boolean; horizontal?: boolean; untitled?: boolean }>();
const emit = defineEmits<{ act: [] }>();

const label = computed(() => (props.busy ? "Uploading…" : props.dropping ? "Drop to upload" : props.step.action));
const actionIcon = computed(() => {
	switch (props.step.key) {
		case "documents":
			return "lucide-upload";
		case "instructions":
		case "dashboards":
			return "lucide-plus";
		default:
			return undefined;
	}
});
const titleId = computed(() => `workspace-setup-${props.step.key}${props.compact ? "-row" : ""}`);
const descriptionId = computed(() => `${titleId.value}-description`);
</script>

<template>
	<article
		class="group relative flex rounded-6 border border-outline-gray-1 bg-surface-base p-2 shadow-sm dark:border-outline-gray-2"
		:class="[
			{ themed: actionIcon },
			compact || horizontal
				? 'items-center gap-3 pe-3 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 has-[button:active]:bg-surface-gray-2 motion-reduce:transition-none'
				: 'flex-col transition-[transform,border-color] duration-[120ms] ease-out-strong can-hover:hover:border-outline-gray-2 has-[button:active]:scale-[0.99] motion-reduce:transition-none',
		]"
		:aria-labelledby="untitled ? undefined : titleId"
		data-slot="workspace-setup-step"
		:data-step="step.key"
		:data-layout="compact ? 'row' : 'card'"
	>
		<div class="relative shrink-0">
			<WorkspaceSetupArt :kind="step.key" :compact="compact || horizontal" />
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
				<h3 v-if="!untitled" :id="titleId" class="text-base font-medium text-ink-gray-9">{{ step.title }}</h3>
				<p v-else class="text-base font-medium text-ink-gray-9">{{ step.action }}</p>
				<p :id="descriptionId" class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ busy || dropping ? label : step.description }}</p>
			</div>
			<Button
				v-if="!compact"
				variant="ghost"
				:icon-left="actionIcon"
				:icon-right="actionIcon ? undefined : 'lucide-chevron-right'"
				:label="label"
				:loading="busy"
				:class="actionIcon ? 'setup-action' : '!text-ink-gray-7'"
				class="shrink-0 after:absolute after:inset-0 after:rounded-6 after:content-['']"
				@click="emit('act')"
			/>
			<template v-else>
				<LoadingIndicator v-if="busy" class="size-4 shrink-0 text-ink-gray-5" />
				<span v-else-if="actionIcon" :class="actionIcon" class="setup-icon size-4 shrink-0" aria-hidden="true" />
				<span v-else class="lucide-chevron-right size-4 shrink-0 text-ink-gray-4" aria-hidden="true" />
				<!-- Over the whole row: the row is the button. -->
				<button
					type="button"
					class="absolute inset-0 cursor-pointer rounded-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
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
				<Button
					:label="label"
					:loading="busy"
					:class="{ 'setup-action': actionIcon }"
					class="after:absolute after:inset-0 after:rounded-6 after:content-['']"
					@click="emit('act')"
				/>
			</div>
		</div>
	</article>
</template>

<style scoped>
[data-step="instructions"] {
	--ink: #5940a4;
	--wash: #f8f6ff;
	--tint: #ede5ff;
	--edge: #ded3fa;
}

[data-theme="dark"] [data-step="instructions"] {
	--ink: #d7c0ff;
	--wash: #272339;
	--tint: #392e55;
	--edge: #514278;
}

[data-step="documents"] {
	--ink: #1f509b;
	--wash: #f2f8ff;
	--tint: #ddefff;
	--edge: #c9e0fa;
}

[data-theme="dark"] [data-step="documents"] {
	--ink: #9fdcff;
	--wash: #172635;
	--tint: #1d395a;
	--edge: #275177;
}

[data-step="dashboards"] {
	--ink: var(--dashboard-ink);
	--wash: var(--dashboard-wash);
	--tint: var(--dashboard-tint);
	--edge: var(--dashboard-active);
}

.themed {
	background-color: var(--wash);
	border-color: var(--edge);
}

.setup-icon,
button.setup-action {
	color: var(--ink);
}

button.setup-action {
	background-color: var(--tint);
}

button.setup-action:active {
	background-color: var(--edge);
}

@media (hover: hover) and (pointer: fine) {
	.themed:hover {
		border-color: var(--ink);
	}
	button.setup-action:hover {
		background-color: var(--edge);
	}
}
</style>
