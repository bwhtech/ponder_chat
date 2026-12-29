<script setup lang="ts">
import { Button, SettingsContent, SettingsDialog, SettingsNavGroup, SettingsNavItem, SettingsPanel, SettingsSidebar } from "frappe-ui";
import { onBeforeUnmount, provide, ref } from "vue";
import { useRouter } from "vue-router";
import { confirmDiscardSettings, SETTINGS_DIRTY_KEY, SETTINGS_TAB_KEY } from "../lib/settings-guard";
import { settingsTab as tab } from "../store";
import BrandingPanel from "./BrandingPanel.vue";
import EmailPanel from "./EmailPanel.vue";
import GeneralPanel from "./GeneralPanel.vue";
import SignInPanel from "./SignInPanel.vue";

/**
 * Settings on wider screens: frappe-ui's SettingsDialog, opened from the account menu or
 * with Cmd+Shift+, (Ctrl+Shift+,). Four tabs: General, Branding (app name and logo), Sign-in
 * (email, and Microsoft) and Email (Outlook, Gmail, or custom SMTP).
 * Tabs that register unsaved changes (such as Email) confirm before closing, switching tabs,
 * or navigating away via a preventive router guard.
 */
const open = defineModel<boolean>("open", { default: false });
const router = useRouter();
const dirtyTabs = ref<Record<string, boolean>>({});
let pendingConfirm: Promise<boolean> | null = null;

provide(SETTINGS_DIRTY_KEY, (name, dirty) => {
	dirtyTabs.value = { ...dirtyTabs.value, [name]: dirty };
});
provide(SETTINGS_TAB_KEY, (next) => onUpdateTab(next));

function hasUnsavedChanges() {
	return Boolean(dirtyTabs.value[tab.value]);
}

function askDiscard(): Promise<boolean> {
	if (!pendingConfirm) {
		pendingConfirm = confirmDiscardSettings().finally(() => {
			pendingConfirm = null;
		});
	}
	return pendingConfirm;
}

async function confirmAndRun(onDiscard: () => void) {
	if (!(await askDiscard())) return;
	dirtyTabs.value = { ...dirtyTabs.value, [tab.value]: false };
	onDiscard();
}

function onUpdateOpen(next: boolean) {
	if (!next && hasUnsavedChanges()) {
		void confirmAndRun(() => (open.value = false));
		return;
	}
	open.value = next;
}

function onUpdateTab(next: string | number | undefined) {
	if (typeof next !== "string" || next === tab.value) return;
	if (hasUnsavedChanges()) {
		void confirmAndRun(() => (tab.value = next));
		return;
	}
	tab.value = next;
}

// Preventive guard: navigating via a link inside the modal or browser Back confirms before changing the route.
const removeGuard = router.beforeEach(async (to, from) => {
	if (!open.value || to.fullPath === from.fullPath) return true;
	if (!hasUnsavedChanges()) {
		open.value = false;
		return true;
	}
	const discard = await askDiscard();
	if (!discard) return false;
	dirtyTabs.value = { ...dirtyTabs.value, [tab.value]: false };
	open.value = false;
	return true;
});
onBeforeUnmount(removeGuard);
</script>

<template>
	<SettingsDialog :open="open" :tab="tab" @update:open="onUpdateOpen" @update:tab="onUpdateTab">
		<SettingsSidebar>
			<SettingsNavGroup label="Settings" class="[&>div:first-child]:text-xs-medium">
				<SettingsNavItem value="general" class="!text-sm [@media(pointer:coarse)]:!h-11">
					<template #prefix><span class="lucide-settings size-4 text-ink-gray-6" aria-hidden="true" /></template>
					General
				</SettingsNavItem>
				<SettingsNavItem value="branding" class="!text-sm [@media(pointer:coarse)]:!h-11">
					<template #prefix><span class="lucide-palette size-4 text-ink-gray-6" aria-hidden="true" /></template>
					Branding
				</SettingsNavItem>
				<SettingsNavItem value="sign-in" class="!text-sm [@media(pointer:coarse)]:!h-11">
					<template #prefix><span class="lucide-key-round size-4 text-ink-gray-6" aria-hidden="true" /></template>
					Sign-in
				</SettingsNavItem>
				<SettingsNavItem value="email" class="!text-sm [@media(pointer:coarse)]:!h-11">
					<template #prefix><span class="lucide-mail size-4 text-ink-gray-6" aria-hidden="true" /></template>
					Email
				</SettingsNavItem>
			</SettingsNavGroup>
		</SettingsSidebar>
		<SettingsContent>
			<SettingsPanel value="general">
				<GeneralPanel />
			</SettingsPanel>
			<SettingsPanel value="branding">
				<BrandingPanel />
			</SettingsPanel>
			<SettingsPanel value="sign-in">
				<SignInPanel />
			</SettingsPanel>
			<SettingsPanel value="email">
				<EmailPanel />
			</SettingsPanel>
		</SettingsContent>
		<!-- Close, as in the chat's Settings. After the content, so the dialog does not open with focus on it. -->
		<Button
			data-slot="settings-close"
			class="absolute right-2 top-2 z-10 after:absolute after:inset-0 after:content-[''] sm:right-8 sm:top-9 [@media(pointer:coarse)]:after:-inset-2"
			variant="ghost"
			icon="lucide-x"
			aria-label="Close settings"
			@click="onUpdateOpen(false)"
		/>
	</SettingsDialog>
</template>
