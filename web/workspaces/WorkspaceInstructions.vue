<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, ref, watch } from "vue";
import { loadMarkdown, Markdown } from "../markdown";
import { setupStep } from "./onboarding";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * The instructions every chat in the workspace follows, on its page, drawn as Markdown,
 * as replies are. For a person who can edit, empty ones are the setup card's ("Add instructions"), and
 * filled ones show their first three lines in a box that opens the instructions dialog: a
 * pencil shows in its corner on hover, and always on touch. A person who can only ask reads
 * them whole: past a length, behind "Show all". Until the Markdown renderer is here
 * (markdown.ts), the text shows as it is.
 */
/** `compact`: the empty card is a row, in a one-column page (WorkspaceAbout.vue). */
const props = defineProps<{ instructions: string; editable: boolean; compact?: boolean }>();
const emit = defineEmits<{ edit: [] }>();

const LONG = 600;
const ADD = computed(() => setupStep("instructions"));
const expanded = ref(false);

function openFromSurface(event: MouseEvent) {
	if (!props.editable) return;
	if ((event.target as HTMLElement | null)?.closest("button, a")) return;
	if (window.getSelection()?.toString()) return;
	emit("edit");
}

watch(
	() => Boolean(props.instructions),
	(filled) => filled && void loadMarkdown().catch(() => undefined),
	{ immediate: true },
);
</script>

<template>
	<section class="flex flex-col gap-3" aria-labelledby="workspace-instructions-heading">
		<div class="flex h-7 items-center justify-between gap-2">
			<h2 id="workspace-instructions-heading" class="text-base-semibold text-ink-gray-9">Instructions</h2>
			<Button
				v-if="editable && instructions"
				variant="ghost"
				icon-left="lucide-pencil"
				label="Edit"
				aria-label="Edit instructions"
				data-slot="workspace-edit-instructions"
				class="touch-target -mr-2"
				@click="emit('edit')"
			/>
		</div>
		<WorkspaceSetupCard
			v-if="!instructions"
			class="flex-1"
			:step="ADD"
			untitled
			:compact="compact"
			:art-size="compact ? 'sm' : undefined"
			data-slot="workspace-add-instructions"
			@act="emit('edit')"
		/>
		<!-- Owners and members share the same readable preview (past LONG, behind Show all). Clicking the surface
		     opens the editor for owners; links and buttons inside remain interactive for both mouse and keyboard users. -->
		<div
			v-else
			:id="editable ? 'workspace-instructions-preview' : undefined"
			class="rounded-4 bg-surface-base px-3.5 py-2.5 ring-1 ring-inset ring-outline-gray-1"
			:class="
				editable
					? 'cursor-pointer transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 [&:not(:has(button:active,a:active))]:active:bg-surface-gray-2 motion-reduce:transition-none'
					: undefined
			"
			@click="openFromSurface"
		>
			<div
				id="workspace-instructions-body"
				data-slot="workspace-instructions"
				class="break-words text-p-sm text-ink-gray-8"
				:class="{ 'line-clamp-[12]': !expanded && instructions.length > LONG }"
				@focusin="instructions.length > LONG && (expanded = true)"
			>
				<component :is="Markdown" v-if="Markdown" :content="instructions" size="sm" :parse-incomplete="false" />
				<p v-else class="whitespace-pre-wrap">{{ instructions }}</p>
			</div>
			<Button
				v-if="instructions.length > LONG"
				variant="ghost"
				size="sm"
				class="touch-target -ml-2 mt-1"
				:label="expanded ? 'Show less' : 'Show all'"
				:aria-expanded="expanded"
				aria-controls="workspace-instructions-body"
				@click="expanded = !expanded"
			/>
		</div>
	</section>
</template>
