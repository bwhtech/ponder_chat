<script setup lang="ts">
import type { UIMessage } from "ai";
import { useMessageScroller, useMessageScrollerVisibility } from "frappe-ui-ai-elements";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { hasRoom, markScale, previewText, RAIL_MIN_ITEMS, railHeight, railIndex, railItems, railTop } from "./prompt-rail";

/**
 * A mark for each message the person sent, down the left of a long chat. Hovering a mark
 * previews that turn (the message, then the start of the reply); a click scrolls to it. Marks
 * of turns on screen are darker. Needs a mouse and room beside the chat column, so it hides on
 * touch screens and narrow windows. Sits inside <Conversation>, beside its content.
 */
const props = defineProps<{
	messages: UIMessage[];
	/** Renders the message if it is above the ones on screen ("Show earlier messages"); true when it had to. */
	reveal: (id: string) => boolean;
}>();

const { scrollToMessage } = useMessageScroller();
const visibility = useMessageScrollerVisibility();

const items = computed(() => railItems(props.messages));
const inView = computed(() => {
	const visible = new Set(visibility.visibleMessageIds);
	return new Set(items.value.filter((item) => item.turn.some((id) => visible.has(id))).map((item) => item.id));
});
/** The turn being read, where keyboard focus starts: else the first turn on screen, else the newest. */
const current = computed(() => {
	const anchored = items.value.findIndex((item) => item.id === visibility.currentAnchorId);
	if (anchored >= 0) return anchored;
	const seen = items.value.findIndex((item) => inView.value.has(item.id));
	return seen >= 0 ? seen : items.value.length - 1;
});

/** The hovered or focused mark, or null. */
const active = ref<number | null>(null);
const activeItem = computed(() => (active.value === null ? undefined : items.value[active.value]));
const preview = computed(() => {
	const item = activeItem.value;
	if (!item) return undefined;
	return { prompt: previewText(item.prompt) || "Your message", reply: previewText(item.reply) };
});
/** The first and last previews line up with their mark's edge, so they stay inside the rail's reach. */
const previewShift = computed(() => (active.value === 0 ? "0%" : active.value === items.value.length - 1 ? "-100%" : "-50%"));

const root = ref<HTMLElement | null>(null);
const strip = ref<HTMLElement | null>(null);
const roomy = ref(false);
let observer: ResizeObserver | undefined;
onMounted(() => {
	const area = root.value?.parentElement;
	if (!area) return;
	observer = new ResizeObserver(() => (roomy.value = hasRoom(area.clientWidth)));
	observer.observe(area);
	roomy.value = hasRoom(area.clientWidth);
});
onBeforeUnmount(() => observer?.disconnect());

const shown = computed(() => roomy.value && items.value.length >= RAIL_MIN_ITEMS);

function pointed(event: MouseEvent) {
	const rect = strip.value?.getBoundingClientRect();
	if (!rect) return null;
	return railIndex({ count: items.value.length, top: rect.top, height: rect.height, y: event.clientY });
}

async function go(index: number | null) {
	const item = index === null ? undefined : items.value[index];
	if (!item) return;
	if (props.reveal(item.id)) {
		// The older rows render, then the scroller holds the reader's row in place as they lay
		// out: its ResizeObserver queues that for the next frame. Jump in the frame after, or an
		// instant jump (reduced motion) is undone.
		await nextTick();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	}
	scrollToMessage(item.id, { align: "start", scrollMargin: 16 });
}

/** A press that began on the rail: a drag from there scrubs the marks. A text selection dragged across does not. */
let pressed = false;
function onMousedown() {
	pressed = true;
	window.addEventListener("mouseup", () => (pressed = false), { once: true });
}

function onMousemove(event: MouseEvent) {
	if (event.buttons !== 0 && !pressed) return;
	active.value = pointed(event);
}

/** A click from the keyboard or a screen reader (no pointer) goes to the message its label names. */
function onClick(event: MouseEvent) {
	void go(event.detail === 0 ? (active.value ?? current.value) : pointed(event));
}

/** The rail sits beside the chat's scroller, not in it: pass the wheel on, so the chat scrolls under it. */
function onWheel(event: WheelEvent) {
	const viewport = root.value?.parentElement?.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]');
	if (!viewport) return;
	event.preventDefault();
	// The scroller stops following a reply when the reader wheels up (its own wheel listener).
	viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: event.deltaY, deltaMode: event.deltaMode }));
	const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
	viewport.scrollBy({ top: event.deltaY * unit });
}

function onKeydown(event: KeyboardEvent) {
	const last = items.value.length - 1;
	const from = active.value ?? current.value;
	const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: last }[event.key];
	if (to !== undefined) {
		event.preventDefault();
		active.value = Math.min(last, Math.max(0, to));
	} else if (event.key === "Enter" || event.key === " ") {
		event.preventDefault();
		void go(active.value);
	} else if (event.key === "Escape" && active.value !== null) {
		// Only the preview closes: a second Escape still reaches the side panel (SidePanel.vue).
		event.preventDefault();
		active.value = null;
	}
}
</script>

<template>
	<!-- Measures the room beside the column. Marks and hover previews need a mouse. -->
	<div ref="root" data-slot="prompt-rail" class="pointer-events-none absolute inset-y-0 left-0 z-10 hidden w-0 [@media(pointer:fine)]:block">
		<nav
			v-if="shown"
			ref="strip"
			aria-label="Your messages"
			class="pointer-events-auto absolute left-3 top-1/2 w-6 -translate-y-1/2"
			:style="{ height: railHeight(items.length) }"
			@wheel="onWheel"
		>
			<button
				type="button"
				class="absolute -inset-y-1.5 -left-1.5 w-9 cursor-pointer rounded-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
				:aria-label="activeItem ? `Go to “${preview?.prompt}”` : `Go to one of your ${items.length} messages`"
				aria-keyshortcuts="ArrowUp ArrowDown Home End Enter"
				@mousemove="onMousemove"
				@mouseleave="active = null"
				@mousedown.prevent="onMousedown"
				@click="onClick"
				@focus="active = current"
				@blur="active = null"
				@keydown="onKeydown"
			/>
			<span
				v-for="(item, index) in items"
				:key="item.id"
				aria-hidden="true"
				data-slot="prompt-rail-mark"
				:data-in-view="inView.has(item.id) || undefined"
				:data-active="index === active || undefined"
				:class="[
					'pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-[transform,background-color] duration-150 ease-out-strong motion-reduce:transition-none',
					index === active ? 'bg-surface-gray-9' : inView.has(item.id) ? 'bg-surface-gray-6' : 'bg-surface-gray-4',
					markScale(active === null ? null : Math.abs(index - active)),
				]"
				:style="{ top: `${railTop(index, items.length)}%` }"
			/>
			<div
				v-if="preview"
				data-slot="prompt-rail-preview"
				class="pointer-events-none absolute left-9 w-80 rounded-6 bg-surface-elevation-2 p-3 shadow-xl ring-1 ring-outline-gray-2"
				:style="{ top: `${railTop(active ?? 0, items.length)}%`, transform: `translateY(${previewShift})` }"
			>
				<p class="truncate text-p-sm font-medium text-ink-gray-9">{{ preview.prompt }}</p>
				<p v-if="preview.reply" class="mt-1 line-clamp-3 text-p-sm text-ink-gray-6">{{ preview.reply }}</p>
			</div>
		</nav>
	</div>
</template>
