<script setup lang="ts">
import { ref } from "vue";
import { features } from "./tour";
import Screenshot from "./Screenshot.vue";

const current = ref<(typeof features)[number]>(features[0]);
</script>
<template>
	<section id="features" class="wrap" aria-label="Product features">
		<div class="choices">
			<button type="button" v-for="feature of features" :key="feature.screen" :aria-pressed="current.screen === feature.screen" @click="current = feature">
				{{ feature.label }}
			</button>
		</div>
		<div class="description" aria-live="polite">
			<h2>{{ current.title }}</h2>
			<p>{{ current.detail }}</p>
		</div>
		<div class="example">
			<Screenshot :key="current.screen" :screen="current.screen" />
		</div>
	</section>
</template>
