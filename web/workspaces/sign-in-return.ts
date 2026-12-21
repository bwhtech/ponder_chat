import { isRecord } from "../json";

/**
 * The Dashboard a sign-in was started for, from its row on the workspace page. On a phone the
 * sign-in uses this tab (connectors/sign-in.ts) and comes back to the workspace's overview
 * (/?w=<slug>&workspace_connector=<id>, server/mcp/routes.ts), which knows nothing of the
 * Dashboard: Shell.vue asks here, and opens it. Kept in this tab's sessionStorage, for as long
 * as a sign-in can take on the server, and read once.
 */
const KEY = "ponder:dashboard-after-sign-in";
const LIFETIME_MS = 10 * 60_000;

export type DashboardAfterSignIn = { workspace: string; dashboard: string };
type Stored = DashboardAfterSignIn & { connector: string; at: number };

export function rememberDashboardAfterSignIn(workspace: string, dashboard: string, connector: string) {
	try {
		sessionStorage.setItem(KEY, JSON.stringify({ workspace, dashboard, connector, at: Date.now() } satisfies Stored));
	} catch {
		// Storage is off (a private window): the sign-in still works, and comes back to the overview.
	}
}

/**
 * The Dashboard to open, back from the sign-in of `connector` in this workspace, and forgets it.
 * Null when none was asked for, or it was for another connector, workspace or an older sign-in.
 */
export function takeDashboardAfterSignIn(workspace: string | null, connector: string | null): DashboardAfterSignIn | null {
	let raw: string | null = null;
	try {
		raw = sessionStorage.getItem(KEY);
		sessionStorage.removeItem(KEY);
	} catch {
		return null;
	}
	const kept = read(raw);
	if (!kept || kept.workspace !== workspace || (connector !== null && kept.connector !== connector)) return null;
	if (Date.now() - kept.at > LIFETIME_MS) return null;
	return { workspace: kept.workspace, dashboard: kept.dashboard };
}

function read(raw: string | null): Stored | null {
	if (!raw) return null;
	try {
		const value: unknown = JSON.parse(raw);
		if (!isRecord(value)) return null;
		const { workspace, dashboard, connector, at } = value;
		if (typeof workspace !== "string" || typeof dashboard !== "string" || typeof connector !== "string" || typeof at !== "number") return null;
		return { workspace, dashboard, connector, at };
	} catch {
		return null;
	}
}
