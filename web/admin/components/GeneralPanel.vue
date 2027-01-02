<script setup lang="ts">
import { Button } from "frappe-ui";
import { inject, onBeforeUnmount, watch } from "vue";
import PanelBody from "../../settings/PanelBody.vue";
import PanelHeader from "../../settings/PanelHeader.vue";
import { useSettingsForm } from "../lib/settings-form";
import { SETTINGS_DIRTY_KEY } from "../lib/settings-guard";
import GeneralSettings from "./GeneralSettings.vue";

/** The General tab of the settings dialog. Mounted only while it shows, so the values load fresh each time. */
const form = useSettingsForm();

const setDirty = inject(SETTINGS_DIRTY_KEY, null);
watch(
	() => form.isDirty,
	(dirty) => setDirty?.("general", dirty),
	{ immediate: true },
);
onBeforeUnmount(() => setDirty?.("general", false));
</script>

<template>
	<PanelHeader title="General">
		<template #actions>
			<Button v-if="!form.loadError" variant="solid" theme="gray" label="Save" :loading="form.saving" :disabled="!form.canSave" @click="form.save" />
		</template>
	</PanelHeader>
	<PanelBody>
		<GeneralSettings :form="form" />
	</PanelBody>
</template>
