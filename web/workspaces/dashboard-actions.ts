import { shallowRef } from "vue";
import { dialog } from "../dialogs";
import { toast } from "../toasts";
import { deleteDashboard, forgetDashboard, type WorkspaceDashboard } from "./dashboards";
import { openWorkspaceDialog } from "./dialogs";
import { openingWorkspace, type WorkspaceSummary } from "./store";

/**
 * The last change made to a workspace from the sidebar (WorkspaceRows.vue), with the Dashboard
 * when one was edited. The workspace's page or the Dashboard's may be open beside it, with a
 * copy of its own: each watches this to show the change.
 */
export const sidebarChange = shallowRef<{ workspaceId: string; edited?: WorkspaceDashboard }>();

/**
 * Add dashboard, or Edit with a `dashboardId`, from the sidebar. Its rows hold neither the
 * workspace's Connectors nor a Dashboard's description, so the workspace is read first.
 */
export async function openDashboardForm(workspace: Pick<WorkspaceSummary, "id" | "slug">, options: { dashboardId?: string; onAdded?: () => void } = {}) {
	const { dashboardId, onAdded } = options;
	try {
		const found = await openingWorkspace(workspace.slug);
		const dashboard = found.dashboards.find((each) => each.id === dashboardId) ?? null;
		if (dashboardId && !dashboard) {
			forgetDashboard(workspace.id, dashboardId);
			toast.error("This dashboard is no longer in the workspace.");
			return;
		}
		openWorkspaceDialog({
			kind: "dashboard",
			workspace: found,
			dashboard,
			onSaved: (saved) => {
				sidebarChange.value = { workspaceId: workspace.id, edited: dashboard ? saved : undefined };
				if (!dashboard) onAdded?.();
			},
			onConnectorAdded: () => (sidebarChange.value = { workspaceId: workspace.id }),
		});
	} catch (error) {
		toast.error((error as Error).message);
	}
}

/** Asks first. The workspace's chats stay, those from this Dashboard too. */
export function askDeleteDashboard(workspaceId: string, dashboard: Pick<WorkspaceDashboard, "id" | "title">, onDeleted: () => void) {
	dialog.danger({
		title: "Delete this dashboard?",
		message: `“${dashboard.title}” leaves this workspace for everyone. Chats in the workspace are kept, those asked from it too.`,
		onConfirm: async () => {
			await deleteDashboard(workspaceId, dashboard.id);
			toast.success(`Deleted “${dashboard.title}”`);
			onDeleted();
		},
	});
}
