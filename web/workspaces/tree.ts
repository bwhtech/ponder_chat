import { ref } from "vue";

/**
 * Which workspaces' Dashboards the sidebar folds away (WorkspaceRows.vue). A workspace with
 * Dashboards shows them under its row until the person folds it, and stays as they left it on
 * this device: only the folded ones are kept, so a new Dashboard's workspace opens unfolded.
 */
const KEY = "ponder-chat:folded-workspaces";

export function readFolded(): ReadonlySet<string> {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
		return new Set(Array.isArray(stored) ? stored.filter((each): each is string => typeof each === "string") : []);
	} catch {
		return new Set();
	}
}

export const foldedWorkspaces = ref<ReadonlySet<string>>(readFolded());

export const dashboardsUnfolded = (workspaceId: string) => !foldedWorkspaces.value.has(workspaceId);

export function unfoldDashboards(workspaceId: string, unfolded: boolean) {
	const next = new Set(foldedWorkspaces.value);
	if (unfolded) next.delete(workspaceId);
	else next.add(workspaceId);
	foldedWorkspaces.value = next;
	try {
		if (next.size) localStorage.setItem(KEY, JSON.stringify([...next]));
		else localStorage.removeItem(KEY);
	} catch {
		// Storage full or off: the fold holds for this page.
	}
}
