<script setup lang="ts">
import { ToastProvider } from "frappe-ui";
import { onBeforeUnmount, onMounted, ref } from "vue";
import { phone } from "./phone";
import { toastsListen } from "./toasts";

/**
 * frappe-ui's toast host. It listens once mounted, after its child vue-sonner, and the waiting
 * toasts go out (toasts.ts).
 *
 * Toasts show at the bottom right, frappe-ui's own place for them, as in /admin. Where a message
 * box is down there (a chat, a Dashboard's chat drawer), they sit just above it, so they never
 * cover Send: `--toast-offset-bottom` is frappe-ui's lift for that, measured as each toast comes.
 * A phone's message box takes the whole width, with the keyboard under it: there they show at
 * the top, 8px under the page's header (48px); vue-sonner adds the safe area itself.
 *
 * An open dialog turns off taps on the rest of the page and closes on a tap outside it. Toasts
 * lie over it, so they take their own taps, and those stay here, as in DialogFrame.vue.
 */
const PHONE = { position: "top-center", offset: { top: "calc(env(safe-area-inset-top) + 56px)" }, mobileOffset: { top: "56px" } };
/** frappe-ui's toast: its width, its distance from the window's edges, and a one-line toast's height. */
const WIDTH = 360;
const EDGE = 24;
const HEIGHT = 44;
const GAP = 8;

const host = ref<HTMLElement>();
const root = document.documentElement;

function place() {
	const left = innerWidth - EDGE - WIDTH;
	const tops = Array.from(document.querySelectorAll('[data-slot="prompt-input"]'))
		.map((box) => box.getBoundingClientRect())
		.filter((box) => box.width && box.right > left - GAP && box.top < innerHeight && box.bottom > innerHeight - EDGE - HEIGHT - GAP)
		.map((box) => box.top);
	if (tops.length) root.style.setProperty("--toast-offset-bottom", `${Math.max(0, innerHeight - Math.min(...tops) + GAP - EDGE)}px`);
	else root.style.removeProperty("--toast-offset-bottom");
}

// A toast is a new element in the host, also one the transcript's own components show.
const toasts = new MutationObserver(place);
onMounted(() => {
	toastsListen();
	if (host.value) toasts.observe(host.value, { childList: true, subtree: true });
	addEventListener("resize", place);
	place();
});
onBeforeUnmount(() => {
	toasts.disconnect();
	removeEventListener("resize", place);
	root.style.removeProperty("--toast-offset-bottom");
});
</script>

<template>
	<div ref="host" class="contents [&_[data-sonner-toast]]:pointer-events-auto" @pointerdown.stop>
		<ToastProvider v-bind="phone ? PHONE : {}" />
	</div>
</template>
