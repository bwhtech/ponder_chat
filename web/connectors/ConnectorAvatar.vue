<script setup lang="ts">
import { Avatar } from "frappe-ui";
import { computed } from "vue";

/**
 * The server's icon on a white tile, so a dark logo still shows in dark mode. Without one,
 * the connector's first letter on a colour picked from its name, so each keeps its colour.
 */
const props = withDefaults(defineProps<{ name: string; icon?: string | null; size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "3xl" }>(), { size: "lg", icon: null });
const THEMES = ["blue", "green", "amber", "violet", "red", "gray"] as const;
const theme = computed(() => THEMES[[...props.name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % THEMES.length]);
</script>

<template>
	<Avatar :label="name" :image="icon ?? undefined" :theme="theme" :size="size" shape="square" :class="icon && 'bg-white p-0.5 ring-1 ring-inset ring-outline-gray-2 [&_img]:object-contain'" />
</template>
