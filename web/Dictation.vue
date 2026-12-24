<script setup lang="ts">
import { PromptInputButton } from "frappe-ui-ai-elements";
import { ref, shallowRef, useTemplateRef, type Component } from "vue";
import { dictationKeysLabel, useDictationKeys } from "./dictation-keys";
import { once } from "./once";
import { toast } from "./toasts";

/**
 * Dictation in the message box: the microphone. Its recorder (DictationRecorder.vue) brings
 * frappe-ui's toasts, which the first page never loads (toasts.ts), so it comes with the first
 * tap, and this button stands in until then. Not drawn where the browser cannot record.
 * Holding Ctrl+Shift+Space records too (dictation-keys.ts).
 */
const props = defineProps<{ disabled?: boolean }>();
const supported = typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
const loading = ref(false);
const recorder = shallowRef<Component>();

const label = matchMedia("(pointer: fine)").matches ? `Dictate (hold ${dictationKeysLabel()})` : "Dictate";

const root = useTemplateRef<HTMLElement>("root");
const speech = () => root.value?.querySelector<HTMLElement>("[data-slot=prompt-input-speech]");
const recording = () => speech()?.dataset.state === "recording";
if (supported)
	useDictationKeys({
		element: () => root.value,
		recording,
		press() {
			if (props.disabled && !recording()) return;
			// The recorder's last button is the microphone, and the tick while it records.
			if (recorder.value) speech()?.querySelector<HTMLElement>("button:last-of-type")?.click();
			else void open();
		},
		cancel: () => speech()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
	});

async function open() {
	if (loading.value) return;
	loading.value = true;
	recorder.value = await loadRecorder().catch(() => undefined);
	loading.value = false;
	if (!recorder.value) toast.error("Dictation could not load. Try again.");
}
</script>

<script lang="ts">
const loadRecorder = once(() => import("./DictationRecorder.vue").then((module) => module.default));
</script>

<template>
	<!-- The spin is set here, as the buttons' tooltip drops a class given to them. -->
	<div v-if="supported" ref="root" class="flex motion-safe:[&_.lucide-loader-circle]:animate-spin">
		<component :is="recorder" v-if="recorder" />
		<PromptInputButton v-else :label="label" :icon="loading ? 'lucide-loader-circle' : 'lucide-mic'" :disabled="disabled" @click="open" />
	</div>
</template>
