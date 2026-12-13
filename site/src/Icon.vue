<script setup lang="ts">
const paths = {
	arrow: "M4 12h16m-7-7 7 7-7 7",
	upRight: "M5 19 19 5M6 5h13v13",
	down: "M12 3v18m-7-7 7 7 7-7",
	plus: "M12 4v16M4 12h16",
	close: "M5 5l14 14M19 5 5 19",
	menu: "M3 8h18M3 16h18",
	expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
	check: "m4 13 5 5L20 6",
	copy: "M9 9h10v10H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
};
defineProps<{ name: keyof typeof paths }>();
</script>
<template>
	<svg class="icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" viewBox="0 0 24 24">
		<path :d="paths[name]" />
	</svg>
</template>
