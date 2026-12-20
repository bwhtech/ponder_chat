<script setup lang="ts">
// Frappe's SpriteIcon with a same-origin Lucide sprite. Never use a workspace-supplied
// name as a CSS class or URL. Without a selection the access icon still follows sharing.
import sprite from "lucide-static/sprite.svg?url";
defineProps<{ name?: string | null; fallback?: string }>();
</script>

<template>
	<svg
		v-if="name && /^[a-z0-9-]+$/.test(name)"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.75"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		:data-icon="name"
	>
		<use :href="`${sprite}#${name}`" />
	</svg>
	<span v-else :class="fallback ?? 'lucide-folder'" aria-hidden="true" />
</template>
