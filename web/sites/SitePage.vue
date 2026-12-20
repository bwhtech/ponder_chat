<script setup lang="ts">
import { Button, LoadingIndicator } from "frappe-ui";
import { ref } from "vue";
import type { FrappeSite } from "../../shared/sites";
import EmptyState from "../EmptyState.vue";

/**
 * A Frappe site in a frame (docs/adr/0003), with the sign-in the person's browser has there. The
 * browser sends the site its cookies only when Ponder and the site share a parent domain.
 * It also keeps the two apart: Ponder sees nothing of what is in the frame, and the sandbox
 * leaves out top navigation, so the site can't take the tab away from Ponder.
 * So `hideTop` can't remove the site's top bar: the frame starts that much higher, and is cut off there.
 */
defineProps<{ site?: FrappeSite }>();

const loading = ref(true);
const reloads = ref(0);

function reload() {
	loading.value = true;
	reloads.value++;
}
</script>

<template>
	<header data-slot="chat-header" class="flex min-h-12 shrink-0 border-b border-outline-gray-1">
		<div class="flex w-full min-w-0 items-center gap-2 px-4 sm:px-5">
			<slot name="start" />
			<h1 class="min-w-0 flex-1 truncate text-lg-semibold text-ink-gray-9">{{ site?.name ?? "Site" }}</h1>
			<template v-if="site">
				<Button class="touch-target !text-ink-gray-6" variant="ghost" icon="lucide-rotate-ccw" :aria-label="`Reload ${site.name}`" title="Reload" @click="reload" />
				<Button
					class="touch-target -mr-1.5 !text-ink-gray-6"
					variant="ghost"
					icon="lucide-external-link"
					:aria-label="`Open ${site.name} in a new tab`"
					title="Open in a new tab"
					:href="site.address"
				/>
			</template>
		</div>
	</header>
	<div v-if="site" class="relative min-h-0 flex-1 overflow-hidden" :aria-busy="loading">
		<div v-if="loading" class="absolute inset-0 flex items-center justify-center"><LoadingIndicator class="size-5 text-ink-gray-5" /></div>
		<iframe
			:key="reloads"
			class="absolute bottom-0 left-0 w-full border-0 bg-white transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
			:class="{ 'opacity-0': loading }"
			:style="{ height: `calc(100% + ${site.hideTop}px)` }"
			:src="site.address"
			:title="site.name"
			sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
			@load="loading = false"
		/>
	</div>
	<EmptyState v-else class="flex-1" icon="lucide-layout-dashboard" title="Site not found" body="It may have been removed. Pick another one in the sidebar." />
</template>
