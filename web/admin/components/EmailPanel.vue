<script setup lang="ts">
import { Badge, Button } from "frappe-ui";
import { inject, onBeforeUnmount, watch } from "vue";
import PanelBody from "../../settings/PanelBody.vue";
import PanelHeader from "../../settings/PanelHeader.vue";
import { useEmailForm } from "../lib/email-form";
import { SETTINGS_DIRTY_KEY } from "../lib/settings-guard";
import EmailSettings from "./EmailSettings.vue";

/** The Email tab of the settings dialog. Header Save/Discard and Unsaved badge stay visible while scrolling. */
const form = useEmailForm();

const setDirty = inject(SETTINGS_DIRTY_KEY, null);
watch(
	() => form.isDirty,
	(dirty) => setDirty?.("email", dirty),
	{ immediate: true },
);
onBeforeUnmount(() => setDirty?.("email", false));
</script>

<template>
	<PanelHeader title="Outgoing email" class="pb-3">
		<template #actions>
			<Badge v-if="!form.loadError && form.isDirty" theme="amber" label="Unsaved" variant="subtle" />
			<Button
				v-if="!form.loadError && form.isDirty"
				variant="ghost"
				label="Discard"
				:disabled="form.busy"
				@click="form.discard"
			/>
			<Button
				v-if="!form.loadError"
				variant="solid"
				theme="gray"
				:label="form.saving ? 'Verifying…' : 'Save'"
				:loading="form.saving"
				:disabled="!form.canSave"
				@click="form.save"
			/>
		</template>
	</PanelHeader>
	<PanelBody fade="subtle">
		<EmailSettings :form="form" />
	</PanelBody>
</template>
