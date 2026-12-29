<script setup lang="ts">
import { Button, Select, SettingsRow, Switch, TextInput } from "frappe-ui";
import { computed, ref, watch } from "vue";
import type { AdminTool } from "../api";
import { SWITCH_TOUCH } from "../lib/touch";

/**
 * A tool's own settings, drawn from the fields it declares (AdminConfigField in
 * server/tools/ToolRegistry.ts). They save together: the server checks them as a whole.
 */
const props = defineProps<{ tool: AdminTool; saving: boolean }>();
const emit = defineEmits<{ save: [config: Record<string, unknown>] }>();

type Field = AdminTool["fields"][number];
type Draft = Record<string, string | boolean>;

/** The controls take text, but for the switch. */
const draftOf = (tool: AdminTool): Draft => {
	const config: Record<string, unknown> = { ...tool.config };
	return Object.fromEntries(
		tool.fields.map(({ key, kind }): [string, string | boolean] => {
			const value = config[key];
			if (kind === "boolean") return [key, value === true];
			return [key, typeof value === "string" || typeof value === "number" ? String(value) : ""];
		}),
	);
};
const draft = ref(draftOf(props.tool));
// By value: the switch and a reload give the tool anew, and must not take what the admin typed.
watch(
	() => JSON.stringify(props.tool.config),
	() => (draft.value = draftOf(props.tool)),
);

const text = (field: Field) => String(draft.value[field.key] ?? "");
const errorOf = (field: Field) => (field.kind === "number" && (!text(field).trim() || !Number.isFinite(Number(text(field)))) ? "Enter a number." : "");
const changedFields = computed(() => {
	const saved = draftOf(props.tool);
	return props.tool.fields.filter(({ key }) => draft.value[key] !== saved[key]);
});
const errors = computed(() => Object.fromEntries(changedFields.value.map((field) => [field.key, errorOf(field)])));
const canSave = computed(() => changedFields.value.length > 0 && !Object.values(errors.value).some(Boolean));

function save() {
	if (!canSave.value || props.saving) return;
	const next = changedFields.value.map((field): [string, unknown] => [field.key, field.kind === "number" ? Number(text(field)) : draft.value[field.key]]);
	emit("save", { ...props.tool.config, ...Object.fromEntries(next) });
}
</script>

<template>
	<form class="mt-3 rounded-6 border border-outline-gray-2 px-4" :aria-label="`${tool.label} settings`" @submit.prevent="save">
		<div class="divide-y divide-outline-gray-1">
			<SettingsRow v-for="field in tool.fields" :key="field.key" :title="field.label">
				<template v-if="field.description || errors[field.key]" #description>
					<span v-if="errors[field.key]" class="text-ink-red-6" role="alert">{{ errors[field.key] }}</span>
					<template v-else>{{ field.description }}</template>
				</template>
				<Switch
					v-if="field.kind === 'boolean'"
					:model-value="draft[field.key] === true"
					:disabled="saving"
					:aria-label="field.label"
					:class="SWITCH_TOUCH"
					@update:model-value="(on: boolean) => (draft[field.key] = on)"
				/>
				<Select
					v-else-if="field.kind === 'select'"
					:model-value="text(field)"
					:options="[...(field.options ?? [])]"
					:disabled="saving"
					:aria-label="field.label"
					class="w-40"
					@update:model-value="(value) => (draft[field.key] = String(value))"
				/>
				<TextInput
					v-else
					:model-value="text(field)"
					:type="field.kind === 'number' ? 'number' : 'text'"
					:disabled="saving"
					:aria-label="field.label"
					class="w-40"
					@update:model-value="(value) => (draft[field.key] = String(value))"
				/>
			</SettingsRow>
		</div>
		<div v-if="changedFields.length" class="flex justify-end gap-2 border-t border-outline-gray-1 py-3">
			<Button type="button" variant="ghost" label="Discard" class="touch-target" :disabled="saving" @click="draft = draftOf(tool)" />
			<Button type="submit" variant="solid" theme="gray" label="Save" class="touch-target" :loading="saving" :disabled="!canSave" />
		</div>
	</form>
</template>
