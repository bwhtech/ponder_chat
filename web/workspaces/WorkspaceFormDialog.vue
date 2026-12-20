<script setup lang="ts">
import { Button, ErrorMessage, FormControl } from "frappe-ui";
import { computed, reactive, ref } from "vue";
import { dialogTitle, INSTRUCTIONS_PLACEHOLDER, NAME_PLACEHOLDER, workspaceDialog, type WorkspaceDialogRequest } from "./dialogs";
import IconFormDialog from "./icons/IconFormDialog.vue";
import { createWorkspace } from "./store";

/**
 * New workspace: its name and the instructions every chat in it follows. Every workspace
 * starts private: its owner shares it afterwards, and an admin can open it to everyone there.
 */
const props = defineProps<{ request: Extract<WorkspaceDialogRequest, { kind: "new" }> }>();
const open = computed({ get: () => workspaceDialog.open, set: (value) => (workspaceDialog.open = value) });

const icon = ref<string | null>(null);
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
	<IconFormDialog v-model:open="open" v-model:icon="icon" kind="workspace" :title="dialogTitle(request)" :saving="saving" @save="save">
		<template #name>
			<FormControl v-model="form.name" class="min-w-0 max-sm:[&_input]:h-11" label="Name" :placeholder="NAME_PLACEHOLDER" :error="nameError" :maxlength="80" autofocus />
		</template>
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
	</IconFormDialog>
</template>
