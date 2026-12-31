<script setup lang="ts">
import { Dropdown, type DropdownOptions } from "frappe-ui";
import { ROW_MENU_TRIGGER_CLASS } from "../sidebar";

/**
 * The ⋯ menu of a sidebar row (WorkspaceRows.vue). Until the row is pointed at or focused
 * (`mounted`), a plain button stands in its place, so a long list mounts no menus.
 */
defineProps<{ label: string; options: DropdownOptions; mounted: boolean; open: boolean }>();
const emit = defineEmits<{ mount: [focusBack?: HTMLElement]; "update:open": [open: boolean] }>();
</script>

<template>
	<Dropdown v-if="mounted" :open="open" :options="options" align="end" @update:open="emit('update:open', $event)">
		<template #trigger>
			<button type="button" data-slot="row-menu-trigger" :class="ROW_MENU_TRIGGER_CLASS" :aria-label="label">
				<span class="lucide-ellipsis size-4" aria-hidden="true" />
			</button>
		</template>
	</Dropdown>
	<button
		v-else
		type="button"
		data-slot="row-menu-trigger"
		aria-haspopup="menu"
		aria-expanded="false"
		:class="ROW_MENU_TRIGGER_CLASS"
		:aria-label="label"
		@pointerenter="emit('mount')"
		@focus="emit('mount', $event.currentTarget as HTMLElement)"
		@click.stop="emit('update:open', true)"
	>
		<span class="lucide-ellipsis size-4" aria-hidden="true" />
	</button>
</template>
