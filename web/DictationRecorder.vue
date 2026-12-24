<script setup lang="ts">
import { PromptInputSpeechButton } from "frappe-ui-ai-elements";
import { onMounted, useTemplateRef } from "vue";
import { ApiError, client, unwrap } from "./api";
import { toast, toastsWanted } from "./toasts";

/**
 * The microphone's recorder, as its own chunk (Dictation.vue loads it with the first tap, so it
 * starts at once). The recording goes to Ponder's server, which has it written out on a Zero
 * Data Retention endpoint and keeps nothing (server/dictation/transcribe.ts).
 */
// The package's button shows frappe-ui's toasts itself, so their host mounts with it (toasts.ts).
toastsWanted.value = true;

const button = useTemplateRef<{ $el: HTMLElement }>("button");
onMounted(() => {
	const microphone = () => button.value?.$el.querySelector("button");
	// The button it stands in for had the focus, unless the keys started it.
	if (document.activeElement === document.body) microphone()?.focus();
	// Later, since Vue ignores a click in the millisecond its listener was added. By then the focus has the tooltip draw a new button.
	setTimeout(() => microphone()?.click(), 20);
});

async function transcribe(audio: Blob) {
	try {
		const { text } = await unwrap(client.api.dictation.$post({}, { init: { body: audio } }));
		if (!text) toast.info("No words were heard in the recording.");
		return text;
	} catch (error) {
		// The server's own reason, such as no credits left. For any other, the button says that it failed.
		if (!(error instanceof ApiError)) throw error;
		toast.error(error.message);
		return "";
	}
}
</script>

<template>
	<PromptInputSpeechButton ref="button" :transcribe="transcribe" />
</template>
