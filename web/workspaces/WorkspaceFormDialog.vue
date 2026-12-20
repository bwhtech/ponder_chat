<script setup lang="ts">
import IconPickerPanel from "./icons/IconPickerPanel.vue";
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";

import { BottomSheet, Button, Dialog, ErrorMessage, FormControl } from "frappe-ui";
import { computed, nextTick, reactive, ref } from "vue";
import { dialogTitle, INSTRUCTIONS_PLACEHOLDER, NAME_PLACEHOLDER, workspaceDialog, type WorkspaceDialogRequest } from "./dialogs";
import { createWorkspace } from "./store";

/**
 * New workspace: its name and the instructions every chat in it follows. Every workspace
 * starts private: its owner shares it afterwards, and an admin can open it to everyone there.
 */
const props = defineProps<{ request: Extract<WorkspaceDialogRequest, { kind: "new" }> }>();
const open = computed({ get: () => workspaceDialog.open, set: (value) => (workspaceDialog.open = value) });

const icon = ref<string | null>(null);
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

const form = reactive({ name: "", instructions: "" });
const nameError = ref("");
const error = ref("");
const saving = ref(false);

async function save() {
	nameError.value = form.name.trim() ? "" : "Give the workspace a name.";
	if (nameError.value || saving.value) return;
	saving.value = true;
	error.value = "";
	try {
		const made = await createWorkspace({ ...(icon.value && { icon: icon.value }), name: form.name.trim(), instructions: form.instructions.trim() });
		// No toast: the new workspace's page opens, under its name, and that says it was made.
		props.request.onMade(made.slug);
		open.value = false;
	} catch (failure) {
		error.value = (failure as Error).message;
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<component :is="phone ? BottomSheet : Dialog" v-model:open="open" :title="choosing ? 'Choose an icon' : dialogTitle(request)" :dismissible="!choosing" size="lg">
		<div v-if="choosing" class="space-y-3" :class="phone && 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]'" @keydown.esc.prevent.stop="back">
			<IconPickerPanel inline :phone="phone" :value="icon" class="overflow-hidden rounded-5 border border-outline-gray-2" @pick="pick" />
			<div class="flex items-center justify-between max-sm:[&_button]:h-11">
				<Button icon-left="lucide-chevron-left" label="Back" @click="back" />
				<Button v-if="icon" variant="ghost" label="Reset to default" @click="pick(null)" />
			</div>
		</div>
		<form v-else class="space-y-4" :class="phone && 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]'" @submit.prevent="save">
			<div class="grid grid-cols-[auto_1fr] items-start gap-3">
				<div class="space-y-1.5">
					<div class="text-sm leading-tighter text-ink-gray-6">Icon</div>
					<button
						ref="trigger"
						type="button"
						aria-label="Choose workspace icon"
						title="Choose workspace icon"
						:disabled="saving"
						class="flex h-7 items-center gap-1.5 rounded-4 bg-surface-gray-2 px-2.5 text-ink-gray-7 transition-colors hover:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 active:bg-surface-gray-4 motion-reduce:transition-none max-sm:h-11"
						@click="choosing = true"
					>
						<WorkspaceIcon :name="icon" class="size-4" />
						<span class="lucide-chevron-down size-3 text-ink-gray-6" aria-hidden="true" />
					</button>
				</div>
				<FormControl v-model="form.name" class="min-w-0 max-sm:[&_input]:h-11" label="Name" :placeholder="NAME_PLACEHOLDER" :error="nameError" :maxlength="80" autofocus />
			</div>
			<FormControl
				v-model="form.instructions"
				type="textarea"
				class="max-sm:[&_textarea]:resize-none"
				label="Instructions (optional)"
				:placeholder="INSTRUCTIONS_PLACEHOLDER"
				:rows="5"
			/>
			<ErrorMessage v-if="error" role="alert" :message="error" />
			<div class="flex flex-wrap items-center justify-end gap-2 pt-2 max-sm:[&_button]:h-11">
				<span class="mr-auto flex items-center gap-1.5 text-xs text-ink-gray-6 max-sm:w-full max-sm:pb-2"
					><span class="lucide-lock size-3" aria-hidden="true" />Private until you share it</span
				>
				<Button :disabled="saving" label="Cancel" @click="open = false" />
				<Button type="submit" variant="solid" theme="gray" :disabled="!form.name.trim()" :loading="saving" label="Create workspace" />
			</div>
		</form>
	</component>
</template>
