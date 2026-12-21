/**
 * Workspace Dashboards (GLOSSARY.md, docs/adr/0001 and 0002): a live page of a Frappe site
 * that a Workspace keeps next to its chats. Each Dashboard uses one of the Workspace's
 * OAuth Connectors, and every person sees it with their own sign-in to that Connector.
 *
 * The page shows in a frame on a host of its own (PONDER_EMBED_HOST), which the server
 * proxies to the Frappe site (server/embed/). Keep this module free of dependencies: the web app
 * and the workflow load this file.
 */

/**
 * What the person who looks at a Dashboard can do with it now, from their own connection to
 * its Connector: "connected" opens it, the others say what to fix first.
 */
export type DashboardStatus = "connected" | "not_connected" | "needs_sign_in" | "disabled" | "error";

/**
 * Why a launch did not open the Dashboard. "scope_restricted": the Frappe site accepts the
 * person's token only on its MCP endpoint, so it can't show its pages with it.
 */
export type DashboardLaunchBlockReason = DashboardStatus | "scope_restricted";

export function dashboardSignInMessage(appName = "Ponder") {
	return `${appName} needs your permission to open site pages and use tools with your Frappe account.`;
}

export const DASHBOARD_SIGN_IN_MESSAGE = dashboardSignInMessage();

export function restrictedDashboardMessage(connectorName: string) {
	return `Your ${connectorName} sign-in only allows MCP tools (scope "mcp"). Open the dashboard in Frappe or ask your administrator about page access.`;
}

/** A row of the sidebar's tree, under its Workspace. */
export type WorkspaceDashboardSidebarItem = Pick<WorkspaceDashboardView, "id" | "slug" | "title" | "icon" | "sharedConnectorId" | "path">;

/** One Dashboard, as the person who asks sees it, with their own status. */
export type WorkspaceDashboardView = {
	id: string;
	/** Its address on the page. Made from the first title, and kept on a rename. */
	slug: string;
	title: string;
	/** A Lucide name, or null for the dashboard grid. */
	icon: string | null;
	description: string;
	sharedConnectorId: string;
	connectorName: string;
	/** The start of the Connector's tool names for this person (`<slug>__<tool>`), or null before they connect it. */
	connectorSlug: string | null;
	mcpUrl: string;
	frappeOrigin: string;
	/** Where the Dashboard opens on the Frappe site: a path, with its query and hash. */
	path: string;
	status: DashboardStatus;
	lastError: string | null;
	createdAt: string;
	updatedAt: string;
};

/** POST /api/workspaces/:id/dashboards/:dashboardId/launch. `launchUrl` is good once, for 60 seconds. */
export type DashboardLaunchResult = { ok: true; launchUrl: string; frappeOrigin: string; embedOrigin: string } | { ok: false; reason: DashboardLaunchBlockReason; message: string };

/** What POST /api/chat takes when the person writes from a Dashboard's chat. The server reads the rest itself. */
export type DashboardContextInput = { dashboardId: string; currentPath?: string };

/** GET /api/me and the boot data: whether this server shows Dashboards, and the origin of their frames. */
export type DashboardsFeature = { enabled: boolean; embedOrigin: string | null };

/** The longest path a Dashboard keeps, after it is made relative to the Frappe site. */
export const MAX_DASHBOARD_PATH = 1_000;
/** The longest current path that a chat turn takes from the page. */
export const MAX_DASHBOARD_CURRENT_PATH = 500;

/**
 * The messages that the Dashboard's frame posts to the Ponder page that opened it, only to
 * that page's origin. `path` is the frame's path, query and hash, sent once each time it changes.
 */
export const DASHBOARD_ROUTE_MESSAGE = "ponder:dashboard-route";
export const DASHBOARD_AUTH_REQUIRED_MESSAGE = "ponder:dashboard-auth-required";
export type DashboardFrameMessage = { type: typeof DASHBOARD_ROUTE_MESSAGE; path: string } | { type: typeof DASHBOARD_AUTH_REQUIRED_MESSAGE; reason: DashboardLaunchBlockReason };
