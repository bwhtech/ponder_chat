<script setup lang="ts">
import { provideToolRenderers } from "frappe-ui-ai-elements";
import type { Component } from "vue";
import { webToolRegistry } from "./builtins";

/**
 * Hands the registry's renderers to the transcript inside it. The library reads them once, as
 * a reply mounts, so ToolContext.vue keys this on the registry's revision: a Tool that comes or
 * goes draws the transcript again.
 */
const tools = webToolRegistry.list();
const renderers: Record<string, Component> = {};
for (const { name, renderer } of tools) if (renderer) renderers[name] = renderer;

provideToolRenderers(renderers, {
	foldable: tools.filter((tool) => tool.display === "folding").map((tool) => tool.name),
	approvals: tools.filter((tool) => tool.customApproval).map((tool) => tool.name),
});
</script>

<template>
	<slot />
</template>
