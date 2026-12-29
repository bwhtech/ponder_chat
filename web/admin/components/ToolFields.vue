<script setup lang="ts">
import { Button, Select, Switch, TextInput } from "frappe-ui";
import { computed, ref, watch } from "vue";
import type { AdminTool } from "../api";
import { SWITCH_TOUCH } from "../lib/touch";

/**
 * A tool's own settings, drawn from the fields it declares (AdminConfigField in
 * server/tools/ToolRegistry.ts). Rendered flat inside its tool row so there is no
 * card-in-card nesting; text/select controls stack below their labels on phones so
 * narrow screens stay legible.
 */
const props = defineProps<{
	tool: AdminTool;
	/** True while this panel's config save is in flight (drives the Save button spinner). */
	saving: boolean;
	/** True while any write on this tool row is in flight (prevents dropped saves). */
	busy?: boolean;
	/** Inline error when saving this tool's settings failed. */
	saveError?: string;
}>();
const emit = defineEmits<{ save: [config: Record<string, unknown>]; dirtyChange: [dirty: boolean] }>();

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
const dirty = computed(() => changedFields.value.length > 0);
watch(dirty, (isDirty) => emit("dirtyChange", isDirty), { immediate: true });

const errors = computed(() => Object.fromEntries(changedFields.value.map((field) => [field.key, errorOf(field)])));
const locked = computed(() => props.saving || Boolean(props.busy));
const canSave = computed(() => dirty.value && !locked.value && !Object.values(errors.value).some(Boolean));
const fieldId = (field: Field) => `tool-${props.tool.name}-field-${field.key}`;
const fieldErrorId = (field: Field) => `tool-${props.tool.name}-err-${field.key}`;

function save() {
	if (!canSave.value) return;
	const next = changedFields.value.map((field): [string, unknown] => [field.key, field.kind === "number" ? Number(text(field)) : draft.value[field.key]]);
	emit("save", { ...props.tool.config, ...Object.fromEntries(next) });
}
</script>

<template>
	<form class="mt-3 border-t border-outline-gray-1 pt-1" :aria-label="`${tool.label} settings`" @submit.prevent="save">
		<div class="divide-y divide-outline-gray-1">
			<div
				v-for="field in tool.fields"
				:key="field.key"
				class="py-3"
				:class="field.kind === 'boolean' ? 'flex items-center justify-between gap-4' : 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4'"
			>
				<div class="min-w-0 flex-1">
					<label :for="fieldId(field)" class="block text-sm-medium leading-5 text-ink-gray-9">{{ field.label }}</label>
					<p v-if="errors[field.key]" :id="fieldErrorId(field)" class="mt-0.5 text-p-sm text-ink-red-6" role="alert">{{ errors[field.key] }}</p>
					<p v-else-if="field.description" class="mt-0.5 text-p-sm text-ink-gray-6">{{ field.description }}</p>
				</div>
				<Switch
					v-if="field.kind === 'boolean'"
					:id="fieldId(field)"
					:model-value="draft[field.key] === true"
					:disabled="locked"
					:aria-label="field.label"
					:class="['shrink-0', SWITCH_TOUCH]"
					@update:model-value="(on: boolean) => (draft[field.key] = on)"
				/>
				<Select
					v-else-if="field.kind === 'select'"
					:id="fieldId(field)"
					:model-value="text(field)"
					:options="[...(field.options ?? [])]"
					:disabled="locked"
					:aria-label="field.label"
					class="w-full shrink-0 text-base sm:w-48 sm:text-sm"
					@update:model-value="(value) => (draft[field.key] = String(value))"
				/>
				<TextInput
					v-else
					:id="fieldId(field)"
					:model-value="text(field)"
					:type="field.kind === 'number' ? 'number' : 'text'"
					:disabled="locked"
					:aria-label="field.label"
					:aria-invalid="Boolean(errors[field.key]) || undefined"
					:aria-describedby="errors[field.key] ? fieldErrorId(field) : undefined"
					class="w-full shrink-0 text-base sm:w-48 sm:text-sm [&_input::-webkit-inner-spin-button]:appearance-none [&_input::-webkit-outer-spin-button]:appearance-none [&_input]:[appearance:textfield]"
					@update:model-value="(value) => (draft[field.key] = String(value))"
				/>
			</div>
		</div>
		<div
			:inert="!dirty && !saveError"
			class="grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong motion-reduce:transition-none"
			:class="dirty || saveError ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
		>
			<div class="overflow-hidden">
				<div class="flex flex-wrap items-center justify-end gap-2 border-t border-outline-gray-1 pt-3" data-slot="config-actions">
					<p class="mr-auto text-p-xs text-ink-red-6" role="status" aria-live="polite" data-slot="config-save-error">
						{{ saveError ?? "" }}
					</p>
					<Button
						type="button"
						variant="ghost"
						label="Discard"
						class="touch-target select-none transition-transform duration-100 active:scale-[0.97] motion-reduce:transform-none"
						:disabled="locked || !dirty"
						@click="draft = draftOf(tool)"
					/>
					<Button
						type="submit"
						variant="solid"
						theme="gray"
						label="Save"
						class="touch-target select-none transition-transform duration-100 active:scale-[0.97] motion-reduce:transform-none"
						:loading="saving"
						:disabled="!canSave"
					/>
				</div>
			</div>
		</div>
	</form>
</template>
