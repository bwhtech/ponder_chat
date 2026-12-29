<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { loadMarkdown, Markdown } from "../markdown";
import { phone } from "../phone";
import { setupStep } from "./onboarding";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * The instructions every chat in the workspace follows, on its page, drawn as Markdown,
 * as replies are. For a person who can edit, empty ones are the setup card's ("Add instructions"), and
 * filled ones show their first three lines in a box that opens the instructions dialog, and a
 * pencil by the heading. A person who can only ask reads them whole: past a length, behind
 * "Show all". A phone shows three lines, and "Show all" whenever those cut the text off: there a
 * tap on the text shows the rest, and only the pencil edits. A link the lines hide shows them
 * all when it takes focus. Until the Markdown renderer is here
 * (markdown.ts), the text shows as it is.
 */
/**
 * `compact`: the empty card is a row, in a one-column page (WorkspaceAbout.vue). `folded`: on a phone,
 * one row in that page's "Set up" group, whose heading is read, not shown.
 */
const props = defineProps<{ instructions: string; editable: boolean; compact?: boolean; folded?: boolean }>();
const emit = defineEmits<{ edit: [] }>();

const LONG = 600;
const ADD = computed(() => setupStep("instructions"));
const expanded = ref(false);

/** Whether the phone's three-line clamp hides text: measured, as Markdown and widths vary. */
const body = ref<HTMLElement>();
const clipped = ref(false);
const measure = () => {
	const element = body.value;
	if (element && !expanded.value) clipped.value = element.scrollHeight > element.clientHeight + 1;
};
const resize = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
watch(body, (element, previous) => {
	if (previous) resize?.unobserve(previous);
	if (element) resize?.observe(element);
	measure();
});
onBeforeUnmount(() => resize?.disconnect());
const canExpand = computed(() => props.instructions.length > LONG || (phone.value && (clipped.value || expanded.value)));

/**
 * What a tap on the text does: on a phone it shows the rest, as the pencil above edits, so a
 * stray tap while scrolling opens nothing; wider, it opens the editor for those who can edit.
 */
const surface = computed(() => (phone.value ? (canExpand.value ? "expand" : null) : props.editable ? "edit" : null));

function openFromSurface(event: MouseEvent) {
	if (!surface.value) return;
	if ((event.target as HTMLElement | null)?.closest("button, a")) return;
	if (window.getSelection()?.toString()) return;
	if (surface.value === "expand") expanded.value = !expanded.value;
	else emit("edit");
}

watch(
	() => Boolean(props.instructions),
	(filled) => filled && void loadMarkdown().catch(() => undefined),
	{ immediate: true },
);
</script>

<template>
	<section class="flex flex-col gap-1 sm:gap-3" :class="{ 'max-sm:gap-0': folded }" aria-labelledby="workspace-instructions-heading">
		<div class="flex h-7 items-center justify-between gap-2" :class="{ 'max-sm:sr-only': folded }">
			<h2 id="workspace-instructions-heading" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Instructions</h2>
			<Button
				v-if="editable && instructions"
				variant="ghost"
				:icon-left="phone ? undefined : 'lucide-pencil'"
				:icon="phone ? 'lucide-pencil' : undefined"
				:label="phone ? undefined : 'Edit'"
				aria-label="Edit instructions"
				data-slot="workspace-edit-instructions"
				class="touch-target -mr-2 max-sm:!text-ink-gray-7"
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
			class="rounded-4 bg-surface-base px-3.5 py-2.5 ring-1 ring-inset ring-outline-gray-1 max-sm:-mx-2 max-sm:flex max-sm:gap-2.5 max-sm:bg-transparent max-sm:px-2 max-sm:ring-0"
			:class="
				surface
					? 'cursor-pointer transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-1 [&:not(:has(button:active,a:active))]:active:bg-surface-gray-2 [&:not(:has(button:active,a:active))]:active:duration-0 motion-reduce:transition-none'
					: undefined
			"
			@click="openFromSurface"
		>
			<span class="flex size-5 shrink-0 items-start justify-center pt-0.5 text-ink-gray-5 sm:hidden" aria-hidden="true"><span class="lucide-scroll-text size-4" /></span>
			<div class="min-w-0 max-sm:flex-1">
				<div
					id="workspace-instructions-body"
					ref="body"
					data-slot="workspace-instructions"
					class="break-words text-p-sm text-ink-gray-8 max-sm:text-p-base max-sm:[&_.prose]:!text-p-base max-sm:[&_.prose]:!text-ink-gray-8"
					:class="[{ 'line-clamp-[12]': !expanded && instructions.length > LONG }, { 'max-sm:line-clamp-3': !expanded }]"
					@focusin="(instructions.length > LONG || (phone && clipped)) && (expanded = true)"
				>
					<component :is="Markdown" v-if="Markdown" :content="instructions" size="sm" :parse-incomplete="false" @vue:updated="measure" @vue:mounted="measure" />
					<p v-else class="whitespace-pre-wrap">{{ instructions }}</p>
				</div>
				<Button
					v-if="canExpand"
					variant="ghost"
					size="sm"
					class="touch-target -ml-2 mt-1 max-sm:!text-ink-gray-7"
					:label="expanded ? 'Show less' : 'Show all'"
					:aria-expanded="expanded"
					aria-controls="workspace-instructions-body"
					@click="expanded = !expanded"
				/>
			</div>
		</div>
	</section>
</template>
