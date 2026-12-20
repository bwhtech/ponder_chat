<script setup lang="ts">
// Adapted from frappe/frappe ui/src/components/IconPicker (MIT, see LICENSE).
import { BottomSheet, Popover } from "frappe-ui";
import { computed, ref } from "vue";
import IconPickerPanel from "./IconPickerPanel.vue";
import WorkspaceIcon from "./WorkspaceIcon.vue";

const props = defineProps<{ value?: string | null; fallback?: string; disabled?: boolean; label: string; phone: boolean }>();
const emit = defineEmits<{ pick: [name: string | null] }>();
const open = ref(false);
// Lucide Static names the organisation glyph “building” in this version.
const defaultIcon = computed(() => (props.fallback === "lucide-building-2" ? "building" : props.fallback?.replace("lucide-", "")));
function pick(name: string | null) {
	open.value = false;
	emit("pick", name);
}
</script>
<template>
	<template v-if="phone">
		<button type="button" class="icon-trigger" :aria-label="label" :disabled="disabled" aria-haspopup="dialog" :aria-expanded="open" @click="open = true">
			<WorkspaceIcon :name="value" :fallback="fallback" class="size-4" />
		</button>
		<BottomSheet v-model:open="open" title="Choose an icon">
			<IconPickerPanel :value="value" :default-icon="defaultIcon" phone @pick="pick" />
		</BottomSheet>
	</template>
	<Popover v-else v-model:open="open" align="start">
		<template #trigger>
			<button type="button" class="icon-trigger" :aria-label="label" :title="label" :disabled="disabled">
				<WorkspaceIcon :name="value" :fallback="fallback" class="size-4" />
			</button>
		</template>
		<IconPickerPanel :value="value" :default-icon="defaultIcon" @pick="pick" />
	</Popover>
</template>

<style scoped>
.icon-trigger {
	@apply flex size-7 shrink-0 items-center justify-center rounded-4 bg-surface-gray-2 text-ink-gray-7 transition-colors duration-150 hover:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 active:bg-surface-gray-4 aria-expanded:bg-surface-gray-3 motion-reduce:transition-none;
}
@media (pointer: coarse) {
	.icon-trigger {
		@apply size-10;
	}
}
</style>
