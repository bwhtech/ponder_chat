import { dialog } from "frappe-ui";
import type { InjectionKey } from "vue";

/**
 * Lets a settings tab (such as EmailPanel) report whether it has unsaved changes so
 * SettingsModal can confirm before closing, switching tabs, or navigating away.
 */
export const SETTINGS_DIRTY_KEY: InjectionKey<(tab: string, dirty: boolean) => void> = Symbol("settings-dirty");

/** Lets a settings panel jump to another tab inside SettingsModal (confirming first if dirty). */
export const SETTINGS_TAB_KEY: InjectionKey<(tab: string) => void> = Symbol("settings-tab");

/** Resolves true if the user chooses to discard unsaved settings changes, or false on cancel/dismiss. */
export function confirmDiscardSettings(message = "You have unsaved changes in this settings tab."): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (discard: boolean) => {
			if (settled) return;
			settled = true;
			resolve(discard);
		};
		dialog.confirm({
			title: "Discard unsaved changes?",
			message,
			confirmLabel: "Discard",
			theme: "red",
			onConfirm: () => finish(true),
			onCancel: () => finish(false),
		});
	});
}
