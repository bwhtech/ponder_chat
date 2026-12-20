<script setup lang="ts">
import { BottomSheet, Button, Dialog } from "frappe-ui";
import { computed, nextTick, ref } from "vue";
import IconPickerPanel from "./IconPickerPanel.vue";
import WorkspaceIcon from "./WorkspaceIcon.vue";

// Keep the picker in the same dialog or sheet. The parent owns the draft while the fields are hidden.
const props = defineProps<{ title: string; saving: boolean; kind: "workspace" | "dashboard" }>();
const emit = defineEmits<{ save: [] }>();
const open = defineModel<boolean>("open", { required: true });
const icon = defineModel<string | null>("icon", { required: true });
const dashboard = computed(() => props.kind === "dashboard");
const label = computed(() => `Choose ${props.kind} icon`);
const phone = matchMedia("(max-width: 639.98px)").matches;
const choosing = ref(false);
const trigger = ref<HTMLButtonElement>();
function back() {
	choosing.value = false;
	void nextTick(() => trigger.value?.focus());
}
function pick(name: string | null) {
	icon.value = name;
	back();
}
</script>
<template>
	<component :is="phone ? BottomSheet : Dialog" v-model:open="open" :title="choosing ? 'Choose an icon' : title" :dismissible="!choosing" size="lg">
		<div v-if="choosing" class="space-y-3" :class="phone && 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]'" @keydown.esc.prevent.stop="back">
			<IconPickerPanel
				inline
				:default-icon="dashboard ? 'layout-dashboard' : 'folder'"
				:phone="phone"
				:value="icon"
				class="overflow-hidden rounded-5 border border-outline-gray-2"
				@pick="pick"
			/>
			<div class="flex items-center justify-between max-sm:[&_button]:h-11">
				<Button icon-left="lucide-chevron-left" label="Back" @click="back" />
				<Button v-if="icon" variant="ghost" label="Reset to default" @click="pick(null)" />
			</div>
		</div>
		<form
			v-else
			novalidate
			:data-slot="dashboard ? 'dashboard-form' : undefined"
			class="space-y-4 [&_[data-slot=description]]:text-xs"
			:class="phone && 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]'"
			@submit.prevent="emit('save')"
		>
			<div class="grid grid-cols-[auto_1fr] items-start gap-3">
				<div class="space-y-1.5">
					<div class="text-sm leading-tighter text-ink-gray-6">Icon</div>
					<button
						ref="trigger"
						type="button"
						:aria-label="label"
						:title="label"
						:disabled="saving"
						class="flex h-7 items-center gap-1.5 rounded-4 bg-surface-gray-2 px-2.5 text-ink-gray-7 transition-colors hover:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 active:bg-surface-gray-4 motion-reduce:transition-none max-sm:h-11"
						@click="choosing = true"
					>
						<WorkspaceIcon :name="icon" :fallback="dashboard ? 'lucide-layout-dashboard' : 'lucide-folder'" class="size-4" :class="{ 'dashboard-ink': dashboard }" />
						<span class="lucide-chevron-down size-3 text-ink-gray-6" aria-hidden="true" />
					</button>
				</div>
				<slot name="name" />
			</div>
			<slot />
		</form>
	</component>
</template>
