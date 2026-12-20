<script setup lang="ts">
// Frappe's IconPickerPanel and IconGrid, with focus kept in the search field.
// Ponder uses Lucide only, so no Desk boot request or custom icon HTML is needed.
import { computed, nextTick, onMounted, ref, shallowRef, useId, watch } from "vue";
import WorkspaceIcon from "./WorkspaceIcon.vue";
import { iconLabel, iconSections } from "./iconSections";

const props = defineProps<{ value?: string | null; defaultIcon?: string; phone?: boolean; inline?: boolean }>();
const emit = defineEmits<{ pick: [name: string | null] }>();
const query = ref("");
const listId = `icon-grid-${useId()}`;
const highlighted = ref<string>();
const tags = shallowRef<Record<string, string[]>>({});
const failed = ref(false);
void import("lucide-static/tags.json").then(
	(data) => (tags.value = data.default),
	() => (failed.value = true),
);
const sections = computed(() => iconSections(query.value, tags.value, props.value ?? props.defaultIcon, props.defaultIcon));
const search = ref<HTMLInputElement>();
onMounted(() => {
	if (props.inline && !props.phone) search.value?.focus({ preventScroll: true });
});
const filtering = computed(() => Boolean(query.value.trim()));
const single = computed(() => filtering.value && sections.value[0]?.icons.length === 1);
const columns = computed(() => (filtering.value ? 2 : props.phone ? 6 : props.inline ? 12 : 8));
const rows = computed(() =>
	sections.value.flatMap(({ icons }) => Array.from({ length: Math.ceil(icons.length / columns.value) }, (_, row) => icons.slice(row * columns.value, (row + 1) * columns.value))),
);
const shown = computed(() => rows.value.flat());
const grid = ref<HTMLElement>();
const optionId = (name: string) => `${listId}-${name}`;
watch(shown, (names) => {
	highlighted.value = query.value.trim() ? names[0] : undefined;
	if (grid.value) grid.value.scrollTop = 0;
});

function onKeydown(event: KeyboardEvent) {
	if (event.isComposing) return;
	if (event.key === "Enter") {
		event.preventDefault();
		if (highlighted.value) emit("pick", highlighted.value);
		return;
	}
	// While typing, left and right move the caret. Up and down visit every match.
	const step = filtering.value ? { ArrowUp: -1, ArrowDown: 1 }[event.key] : { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 0, ArrowDown: 0 }[event.key];
	if (step === undefined || !shown.value.length) return;
	event.preventDefault();
	const start = highlighted.value ?? (props.value && shown.value.includes(props.value) ? props.value : null);
	if (!start) highlighted.value = event.key === "ArrowUp" || event.key === "ArrowLeft" ? shown.value.at(-1) : shown.value[0];
	else if (step) highlighted.value = shown.value[Math.min(Math.max(shown.value.indexOf(start) + step, 0), shown.value.length - 1)];
	else {
		const row = rows.value.findIndex((icons) => icons.includes(start));
		const target = rows.value[row + (event.key === "ArrowUp" ? -1 : 1)];
		if (target) highlighted.value = target[Math.min(rows.value[row]?.indexOf(start) ?? 0, target.length - 1)];
	}
	void nextTick(() => {
		if (highlighted.value) document.getElementById(optionId(highlighted.value))?.scrollIntoView({ block: "nearest" });
	});
}
</script>
<template>
	<div class="flex flex-col" :class="inline ? '' : phone ? 'pb-[max(1rem,env(safe-area-inset-bottom))]' : 'w-[19rem] max-h-[var(--reka-popover-content-available-height)]'">
		<div class="flex shrink-0 items-center gap-2 max-sm:min-h-11 border-b border-outline-gray-1 px-3 focus-within:border-outline-gray-4">
			<span class="lucide-search size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
			<input
				ref="search"
				v-model="query"
				type="text"
				autocomplete="off"
				placeholder="Search icons"
				aria-label="Search icons"
				role="combobox"
				aria-expanded="true"
				:aria-controls="listId"
				:aria-activedescendant="highlighted && optionId(highlighted)"
				class="min-w-0 flex-1 border-0 bg-transparent px-0 py-2 text-base text-ink-gray-8 outline-none placeholder:text-ink-gray-5 focus:ring-0 max-sm:text-[16px]"
				@keydown="onKeydown"
			/>
			<button
				v-if="query"
				type="button"
				aria-label="Clear search"
				class="flex size-7 items-center justify-center rounded-4 max-sm:size-11 text-ink-gray-6 hover:bg-surface-gray-2"
				@click="
					query = '';
					search?.focus();
				"
			>
				<span class="lucide-x size-4" aria-hidden="true" />
			</button>
		</div>
		<div
			ref="grid"
			:id="listId"
			role="listbox"
			aria-label="Icons"
			class="scroll-fade-y scrollbar-thin min-h-0 overflow-y-auto overscroll-contain p-2 [--scroll-fade-size:16px] [--scroll-fade-range:16px]"
			:class="phone ? 'h-[min(48dvh,19.5rem)]' : inline ? 'h-[min(52dvh,20.5rem)]' : 'h-[27.25rem]'"
			@mousedown.prevent
		>
			<div
				v-for="section in sections"
				:key="section.label"
				role="group"
				:aria-label="section.label"
				class="mb-2 last:mb-0"
				:class="{ 'flex h-full items-center justify-center': single }"
			>
				<div v-if="!query.trim()" class="px-1.5 py-1.5 text-xs-medium text-ink-gray-6">{{ section.label }}</div>
				<div class="grid gap-1" :class="single ? 'grid-cols-1' : filtering ? 'grid-cols-2' : phone ? 'grid-cols-6' : inline ? 'grid-cols-12' : 'grid-cols-8'">
					<button
						v-for="icon in section.icons"
						:id="optionId(icon)"
						:key="icon"
						type="button"
						role="option"
						tabindex="-1"
						:aria-selected="icon === (value ?? defaultIcon ?? 'folder')"
						:aria-label="iconLabel(icon)"
						:title="iconLabel(icon)"
						:data-highlighted="icon === highlighted || undefined"
						class="flex min-w-0 items-center rounded-4 text-ink-gray-7 hover:bg-surface-gray-2 active:bg-surface-gray-3 data-[highlighted]:bg-surface-gray-3 aria-selected:bg-surface-gray-3 aria-selected:text-ink-gray-9 aria-selected:ring-1 aria-selected:ring-inset aria-selected:ring-outline-gray-4"
						:class="single ? 'flex-col justify-center gap-2 px-6 py-4' : [phone ? 'h-11' : 'h-8', filtering ? 'gap-2 px-2' : 'justify-center']"
						@click="emit('pick', icon)"
					>
						<WorkspaceIcon :name="icon" class="shrink-0" :class="single ? 'size-7' : 'size-4'" />
						<span v-if="filtering" class="max-w-full truncate text-sm capitalize">{{ iconLabel(icon) }}</span>
					</button>
				</div>
			</div>
			<p v-if="!sections.length" role="status" class="flex h-full flex-col items-center justify-center gap-2 text-center text-p-sm text-ink-gray-6">
				<span class="lucide-search size-5 text-ink-gray-5" aria-hidden="true" />
				{{ failed ? "Icons could not load." : !Object.keys(tags).length ? "Loading icons…" : "No matching icons" }}
			</p>
		</div>
		<button
			v-if="value && !inline"
			type="button"
			class="shrink-0 border-t border-outline-gray-1 px-3 py-2.5 text-left text-sm text-ink-gray-7 hover:bg-surface-gray-2"
			@click="emit('pick', null)"
		>
			Reset to default
		</button>
	</div>
</template>
