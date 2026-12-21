import { computed, nextTick, onMounted, reactive, ref } from "vue";
import { brandName } from "../brand";
import type { WorkspaceConnector } from "./connectors";
import type { WorkspaceDashboard } from "./dashboards";
import type { WorkspaceDetail } from "./store";

/**
 * The workspace dialogs: New workspace, Instructions, Add connector, Add or Edit dashboard and Share (WorkspaceDialogs.vue). Their
 * code loads the first time one opens; meanwhile the shell draws the dialog's frame and fields
 * (WorkspaceDialogPlaceholder.vue), as it does for Settings. `request` stays after closing, so
 * the dialog can play its closing transition. A document's Details open in the side panel
 * (DocumentDetails.vue).
 *
 * `quiet`: no "saved" toast for the instructions. The page asks for it when the save does a
 * setup step still to do: the step's card leaves and the status line says so, where a toast
 * would cover them (WorkspacePage.vue). Share saves each change at once, and shows it in the
 * dialog, with no toast: `onSaved` gets each answer, and `onGone` runs when the person can no
 * longer use the workspace, or it was deleted.
 */
export type WorkspaceDialogRequest =
	/** `onMade` opens the new workspace as the sidebar does. */
	| { kind: "new"; onMade: (slug: string) => void }
	| { kind: "instructions"; workspace: WorkspaceDetail; onSaved: (workspace: WorkspaceDetail) => void; quiet?: boolean }
	| { kind: "connector"; workspaceId: string; onSaved: (connector: WorkspaceConnector) => void; onAuthenticateNow: (connector: WorkspaceConnector) => void }
	| { kind: "share"; workspace: WorkspaceDetail; onSaved: (workspace: WorkspaceDetail) => void; onGone: () => void }
	/**
	 * Add dashboard (`dashboard: null`) or Edit. Its "Connect a Frappe site" adds an OAuth
	 * Connector to the workspace on the way: `onConnectorAdded` hands it to the page.
	 */
	| {
			kind: "dashboard";
			workspace: Pick<WorkspaceDetail, "id" | "connectors">;
			dashboard: WorkspaceDashboard | null;
			onSaved: (dashboard: WorkspaceDashboard) => void;
			onConnectorAdded?: (connector: WorkspaceConnector) => void;
	  };

/** `serial` goes up with each request, so a dialog opened again starts from its workspace, not from what was typed before. */
export const workspaceDialog = reactive({ open: false, serial: 0, request: null as WorkspaceDialogRequest | null });
/** A workspace dialog opened once: the shell keeps its code mounted from then on. */
export const workspaceDialogUsed = ref(false);

export function openWorkspaceDialog(request: WorkspaceDialogRequest) {
	workspaceDialog.request = request;
	workspaceDialog.serial++;
	workspaceDialog.open = true;
	workspaceDialogUsed.value = true;
}

export function closeWorkspaceDialog() {
	workspaceDialog.open = false;
}

/**
 * A dialog with no field to start in (Share on a phone) rests on its frame, as reka-ui
 * does when there is nothing to focus, not on ×: opened from a menu, × would wear its focus
 * ring as if chosen. Tab still reaches ×. It runs after frappe-ui's own focus on open, which
 * waits a tick and a frame too.
 */
export function useFrameFocus() {
	onMounted(() =>
		nextTick(() =>
			requestAnimationFrame(() => {
				const active = document.activeElement;
				if (active instanceof HTMLButtonElement) active.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
			}),
		),
	);
}

/** Share's words, in the dialog and in its stand-in. */
export const ROLE_LABELS = { ask: "Can ask", edit: "Can edit" } as const;
export const GENERAL_ACCESS = {
	none: { label: "Only people added", icon: "lucide-lock" },
	ask: { label: "Everyone in the organisation", icon: "lucide-building-2" },
} as const;
export const ADD_PEOPLE = "Add people or teams";

/** The line under General access: what it means, or, for a person who can't change it, who can. */
export function generalAccessNote(orgAccess: "none" | "ask", canChange: boolean) {
	if (!canChange) return orgAccess === "none" ? "Only an admin can open a workspace to everyone." : "Only an admin can change this.";
	return orgAccess === "none" ? "Only the people above can open it." : "Everyone can find it and ask. People above with Can edit can also change it.";
}

/** The placeholders of New workspace and Instructions, in the dialogs and in their stand-in. */
export const NAME_PLACEHOLDER = "e.g. HR policies";
export const INSTRUCTIONS_PLACEHOLDER = computed(() => `Tell ${brandName.value} how to answer here.`);
/** Add dashboard's fields, in the dialog and in its stand-in. */
export const DASHBOARD_TITLE_PLACEHOLDER = "e.g. Sales this month";
export const DASHBOARD_PATH_PLACEHOLDER = "/app or /insights/dashboards/…";

/** The Instructions dialog is wider than the others, for its Markdown editor: frappe-ui's Dialog size, and its width in the stand-in. */
export const INSTRUCTIONS_DIALOG_SIZE = "2xl";
export const INSTRUCTIONS_DIALOG_WIDTH = "max-w-2xl";

/** The dialog's title, in the dialog and in its stand-in. */
export function dialogTitle(request: WorkspaceDialogRequest) {
	if (request.kind === "new") return "New workspace";
	if (request.kind === "instructions") return "Instructions";
	if (request.kind === "connector") return "Add workspace connector";
	if (request.kind === "dashboard") return request.dashboard ? "Edit dashboard" : "Add dashboard";
	return `Share “${request.workspace.name}”`;
}
