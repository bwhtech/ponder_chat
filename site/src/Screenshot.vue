<script setup lang="ts">
import { computed, ref } from "vue";
import { screens, type Screen } from "./tour";
import Icon from "./Icon.vue";

const props = defineProps<{ screen: Screen; priority?: boolean; responsive?: boolean }>();
const preview = computed(() => screens[props.screen]);
const viewer = ref<HTMLDialogElement>();
const zoomed = ref(false);
const full = ref(preview.value);

function enlarge() {
	full.value = props.responsive && matchMedia("(max-width: 600px)").matches ? screens.mobile : preview.value;
	zoomed.value = false;
	viewer.value?.showModal();
}
</script>
<template>
	<button type="button" class="shot" @click="enlarge" aria-haspopup="dialog">
		<picture>
			<source v-if="responsive" media="(max-width: 600px)" :srcset="screens.mobile.src" width="390" height="645" />
			<img v-bind="preview" :loading="priority ? 'eager' : 'lazy'" :fetchpriority="priority ? 'high' : 'auto'" />
		</picture>
		<span class="expand"><Icon name="expand" /><span class="sr-only">Enlarge screenshot</span></span>
	</button>
	<dialog ref="viewer" class="viewer" aria-label="Expanded screenshot" @click.self="viewer?.close()">
		<button type="button" class="close" aria-label="Close screenshot" @click="viewer?.close()"><Icon name="close" /></button>
		<button type="button" class="zoom" :class="{ zoomed }" :aria-label="zoomed ? 'Fit to screen' : 'Zoom to full resolution'" @click="zoomed = !zoomed">
			<img v-bind="full" loading="lazy" />
		</button>
	</dialog>
</template>
