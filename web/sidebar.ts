import { onBeforeUnmount, ref } from "vue";

/**
 * Whether the wide screen's sidebar is hidden (ChatsPanel.vue, Shell.vue). Kept on this
 * browser and read before the first draw, so a reload never flashes it open and hides it again.
 */
export const SIDEBAR_STORAGE_KEY = "ponder-chat:sidebar-collapsed";

/** Shared class for trailing row overflow (⋯) triggers across chats and workspaces. */
export const ROW_MENU_TRIGGER_CLASS =
	"relative flex h-6 w-7 items-center justify-center rounded-4 text-ink-gray-5 opacity-0 transition-[color,opacity,transform] duration-150 ease-out-strong after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] hover:text-ink-gray-8 focus-visible:outline-none keyboard-focus:opacity-100 keyboard-focus:ring-2 keyboard-focus:ring-inset keyboard-focus:ring-outline-gray-4 active:scale-[0.96] active:text-ink-gray-9 aria-expanded:opacity-100 data-[state=open]:opacity-100 group-hover/sidebar-item:opacity-100 motion-reduce:transform-none motion-reduce:transition-opacity [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:text-ink-gray-5 [@media(pointer:coarse)]:dark:text-ink-gray-6 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:after:inset-0";

function readCollapsed() {
	try {
		return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

export const sidebarCollapsed = ref(readCollapsed());
/** Counts explicit user toggles (kept for tests/instrumentation). */
export const sidebarToggleCount = ref(0);
/** Briefly true when toggled via keyboard shortcut (⌘B / Ctrl+B) so the toggle snaps without animation, then clears so hover/press transitions resume. */
export const sidebarToggleInstant = ref(false);
let instantFrame = 0;

function clearInstantNextPaint() {
	if (typeof requestAnimationFrame === "undefined") return;
	cancelAnimationFrame(instantFrame);
	instantFrame = requestAnimationFrame(() => {
		instantFrame = requestAnimationFrame(() => {
			sidebarToggleInstant.value = false;
		});
	});
}

export function setSidebarCollapsed(collapsed: boolean, { instant = false } = {}) {
	if (sidebarCollapsed.value === collapsed) return;
	sidebarToggleInstant.value = instant;
	sidebarCollapsed.value = collapsed;
	sidebarToggleCount.value += 1;
	if (instant) clearInstantNextPaint();
	try {
		localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
	} catch {
		// Private windows and blocked storage: kept until the page loads again.
	}
}

export function toggleSidebar(options?: { instant?: boolean }) {
	setSidebarCollapsed(!sidebarCollapsed.value, options);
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
		toggleSidebar({ instant: true });
	}
	addEventListener("keydown", onKeydown);
	onBeforeUnmount(() => removeEventListener("keydown", onKeydown));
}
