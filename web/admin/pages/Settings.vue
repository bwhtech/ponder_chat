<script setup lang="ts">
import { Badge, Button, PageHeaderMobile } from "frappe-ui";
import { provide, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute } from "vue-router";
import AccountMenu from "../components/AccountMenu.vue";
import BrandingSettings from "../components/BrandingSettings.vue";
import EmailSettings from "../components/EmailSettings.vue";
import GeneralSettings from "../components/GeneralSettings.vue";
import SignInSettings from "../components/SignInSettings.vue";
import { useEmailForm } from "../lib/email-form";
import { confirmDiscardSettings, SETTINGS_DIRTY_KEY } from "../lib/settings-guard";
import { useSettingsForm } from "../lib/settings-form";

/**
 * Settings on a phone, where the settings dialog would leave too little room: General, then
 * Branding, Sign-in and Outgoing email, on one page. Wider screens open the dialog (router.ts).
 * General's Save appears in the header only when General has changes; Outgoing email shows a
 * sticky bottom Save bar whenever its fields have unsaved changes, and leaving confirms first
 * for any unsaved section (General, Branding App name, or Outgoing email).
 */
const form = useSettingsForm();
const emailForm = useEmailForm();
const dirtySections = ref<Record<string, boolean>>({});

provide(SETTINGS_DIRTY_KEY, (name, dirty) => {
	dirtySections.value = { ...dirtySections.value, [name]: dirty };
});

// A link to one of the dialog's tabs, such as the Tools page's to #email, goes to its section once the ones above have their height.
const route = useRoute();
watch(
	() => form.loading,
	(loading) => {
		if (!loading && route.hash) document.getElementById(`settings-${route.hash.slice(1)}`)?.scrollIntoView();
	},
	{ flush: "post", once: true },
);

onBeforeRouteLeave(async () => {
	const hasDirtySection = Object.values(dirtySections.value).some(Boolean);
	if (!(emailForm.isDirty || form.canSave || hasDirtySection)) return true;
	return confirmDiscardSettings("You have unsaved settings changes.");
});
</script>

<template>
	<PageHeaderMobile title="Settings">
		<template #prefix><AccountMenu compact /></template>
		<template #suffix>
			<Button
				v-if="!form.loadError && (form.canSave || form.saving)"
				variant="solid"
				theme="gray"
				label="Save general"
				:loading="form.saving"
				:disabled="!form.canSave"
				@click="form.save"
			/>
		</template>
	</PageHeaderMobile>
	<div class="px-3 pb-6">
		<GeneralSettings :form="form" />
		<!-- Its own top padding makes the 32px between sections. -->
		<BrandingSettings id="settings-branding" v-if="!form.loadError" class="mt-4" />
		<SignInSettings id="settings-sign-in" v-if="!form.loadError" heading class="mt-4" />
		<EmailSettings id="settings-email" v-if="!form.loadError" :form="emailForm" heading class="mt-4" />
	</div>
	<!-- Sticky bar whenever outgoing email has unsaved changes so Save stays reachable without scrolling. -->
	<div
		v-if="!form.loadError && emailForm.isDirty"
		class="sticky bottom-0 z-20 flex items-center justify-between gap-2 border-t border-outline-gray-2 bg-surface-base px-3 py-2.5 shadow-sm"
	>
		<Badge theme="amber" label="Unsaved" variant="subtle" />
		<div class="flex items-center gap-2">
			<Button type="button" class="touch-target" variant="ghost" label="Discard" :disabled="emailForm.busy" @click="emailForm.discard" />
			<Button
				type="button"
				class="touch-target"
				variant="solid"
				theme="gray"
				:label="emailForm.saving ? 'Verifying…' : 'Save email settings'"
				:loading="emailForm.saving"
				:disabled="!emailForm.canSave"
				@click="emailForm.save"
			/>
		</div>
	</div>
</template>
