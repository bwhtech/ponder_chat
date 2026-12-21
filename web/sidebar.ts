import { onBeforeUnmount, ref } from "vue";

/**
 * Whether the wide screen's sidebar is hidden (ChatsPanel.vue, Shell.vue). Kept on this
 * browser and read before the first draw, so a reload never flashes it open and hides it again.
 */
export const SIDEBAR_STORAGE_KEY = "ponder-chat:sidebar-collapsed";

function readCollapsed() {
	try {
		return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

export const sidebarCollapsed = ref(readCollapsed());
/** Counts explicit user toggles so the receiving toggle plays its spring gulp only on interaction, never on first load. */
export const sidebarToggleCount = ref(0);

export function setSidebarCollapsed(collapsed: boolean) {
	if (sidebarCollapsed.value === collapsed) return;
	sidebarCollapsed.value = collapsed;
	sidebarToggleCount.value += 1;
	try {
		localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
	} catch {
		// Private windows and blocked storage: kept until the page loads again.
	}
}

export function toggleSidebar() {
	setSidebarCollapsed(!sidebarCollapsed.value);
}

/** Platform-appropriate label for tooltips ("⌘B" on macOS, "Ctrl+B" elsewhere). */
export function sidebarShortcutLabel() {
	if (typeof navigator === "undefined") return "Ctrl+B";
	return /mac|iphone|ipad/i.test(navigator.userAgent) ? "⌘B" : "Ctrl+B";
}

/** Binds Cmd+B / Ctrl+B while the desktop sidebar is active. */
export function useSidebarShortcut(enabled: () => boolean) {
	function onKeydown(event: KeyboardEvent) {
		if (!enabled()) return;
		if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.code !== "KeyB") return;
		event.preventDefault();
		toggleSidebar();
	}
	addEventListener("keydown", onKeydown);
	onBeforeUnmount(() => removeEventListener("keydown", onKeydown));
}
