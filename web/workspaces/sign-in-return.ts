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

/** Forgets it: the sign-in it was kept for did not start. */
export function forgetDashboardAfterSignIn() {
	try {
		sessionStorage.removeItem(KEY);
	} catch {
		// Nothing was kept.
	}
}

/** How the sign-in came back: its workspace and connector, when the callback page named them, and whether it failed. */
export type SignInReturn = { workspace: string | null; connector: string | null; failed: boolean };

/**
 * The Dashboard to open, back from a sign-in, and forgets it. A sign-in that worked opens it only
 * for that workspace and connector. One that failed (cancelled, or refused by the server, which
 * may not name the workspace then) opens it too, so its own page offers the sign-in again.
 * Null when none was asked for, it was for another workspace or connector, or an older sign-in.
 */
export function takeDashboardAfterSignIn(back: SignInReturn): DashboardAfterSignIn | null {
	let raw: string | null = null;
	try {
		raw = sessionStorage.getItem(KEY);
		sessionStorage.removeItem(KEY);
	} catch {
		return null;
	}
	const kept = read(raw);
	if (!kept || Date.now() - kept.at > LIFETIME_MS) return null;
	if (back.workspace !== null && kept.workspace !== back.workspace) return null;
	if (!back.failed && (back.workspace === null || kept.connector !== back.connector)) return null;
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
