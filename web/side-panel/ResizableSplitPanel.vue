<script setup lang="ts">
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from "reka-ui";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

/**
 * Horizontal resizable split layout shared by the app-level SidePanel (Shell.vue) and
 * the Dashboard chat drawer (DashboardPage.vue).
 *
 * On wide screens (lg, >= 1024px) the secondary panel sits beside the main pane with a
 * keyboard- and pointer-draggable divider, remembering its last desktop width across
 * open/close cycles. Below lg the secondary panel renders outside the split's panels, where its
 * own fixed positioning covers the page, and the main pane is marked inert. One Teleport moves
 * the same mounted content between the two, which keeps drafts, scroll position and live streams.
 */
const props = withDefaults(
	defineProps<{
		open: boolean;
		mainId: string;
		panelId: string;
		defaultWidth?: number;
		minWidth?: number;
		maxWidth?: number;
		minMainPercent?: number;
		resizeLabel?: string;
		resizeTitle?: string;
		dataSlot?: string;
	}>(),
	{
		defaultWidth: 440,
		minWidth: 380,
		maxWidth: 720,
		minMainPercent: 40,
		resizeLabel: "Resize side panel",
		resizeTitle: "Drag to resize panel",
		dataSlot: "resizable-split",
	},
);

const emit = defineEmits<{ coveredChange: [covered: boolean] }>();

const wide = matchMedia("(min-width: 1024px)");
const beside = ref(wide.matches);

// Observe after Reka mounts so it measures the new desktop width before restoring the panel.
let viewport: ResizeObserver | undefined;
onMounted(() => {
	viewport = new ResizeObserver(() => (beside.value = wide.matches));
	viewport.observe(document.documentElement);
});
onBeforeUnmount(() => viewport?.disconnect());

const covered = computed(() => props.open && !beside.value);
const split = computed(() => props.open && beside.value);
const panelHost = shallowRef<HTMLElement>();

let panelWidth = Math.min(props.maxWidth, Math.max(props.minWidth, props.defaultWidth));

function rememberWidth(width: number) {
	if (wide.matches && width >= props.minWidth) panelWidth = Math.min(props.maxWidth, width);
}

watch(covered, (now) => emit("coveredChange", now), { immediate: true });
</script>

<template>
	<SplitterGroup direction="horizontal" :keyboard-resize-by="2" class="min-h-0 min-w-0 flex-1" :data-slot="dataSlot">
		<SplitterPanel :id="mainId" :order="1" :min-size="minMainPercent" class="flex min-w-0 flex-col" :inert="covered || undefined">
			<slot name="main" />
		</SplitterPanel>

		<!-- Keep the handle mounted so Reka can bind its keyboard controls when the split opens. -->
		<SplitterResizeHandle
			v-show="split"
			:disabled="!split"
			:aria-label="resizeLabel"
			aria-orientation="vertical"
			:title="resizeTitle"
			data-slot="split-resize-handle"
			class="split-divider relative z-10 -me-px w-px shrink-0 bg-[var(--outline-gray-1)] focus-visible:outline-none"
		/>

		<template v-if="open">
			<SplitterPanel
				v-if="beside"
				:id="panelId"
				:order="2"
				size-unit="px"
				:default-size="panelWidth"
				:min-size="minWidth"
				:max-size="maxWidth"
				:style="{ minWidth: `${minWidth}px`, maxWidth: `${maxWidth}px` }"
				@resize="rememberWidth"
			>
				<!-- isolate: a sticky bar in the panel never paints over the divider. -->
				<div ref="panelHost" class="isolate flex h-full min-w-0" />
			</SplitterPanel>
			<Teleport :to="panelHost ?? 'body'" :disabled="!panelHost">
				<slot name="panel" />
			</Teleport>
		</template>
	</SplitterGroup>
</template>

<style scoped>
/* Extend the hit area over iframes/content so they never swallow the initial pointer press. */
.split-divider::before {
	content: "";
	position: absolute;
	inset: 0 -5px;
	cursor: ew-resize;
}
.split-divider::after {
	content: "";
	position: absolute;
	top: 50%;
	left: -1px;
	width: 3px;
	height: 1.5rem;
	transform: translateY(-50%);
	border-radius: 2px;
	background: var(--outline-gray-3);
}
.split-divider:is(:focus-visible, [data-state="hover"], [data-state="drag"]) {
	background: var(--outline-gray-4);
}
.split-divider:is(:focus-visible, [data-state="hover"], [data-state="drag"])::after {
	background: var(--ink-gray-6);
}
@media (pointer: coarse) {
	.split-divider::before {
		inset-inline: -15px;
	}
}
</style>
