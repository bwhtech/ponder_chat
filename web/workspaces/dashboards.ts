import { readonly, ref } from "vue";
import {
	DASHBOARD_AUTH_REQUIRED_MESSAGE,
	DASHBOARD_ROUTE_MESSAGE,
	dashboardSignInMessage,
	MAX_DASHBOARD_CURRENT_PATH,
	MAX_DASHBOARD_PATH,
	restrictedDashboardMessage,
	type DashboardLaunchBlockReason,
	type DashboardLaunchResult,
	type WorkspaceDashboardSidebarItem,
	type WorkspaceDashboardView,
} from "../../shared/dashboards";
import { client, unwrap } from "../api";
import { brandName } from "../brand";
import { isRecord } from "../json";
import { peekWorkspace, writeWorkspace } from "./cache";
import { setSidebarDashboards, workspaceById } from "./store";

/**
 * Workspace Dashboards on the page (GLOSSARY.md, docs/adr/0001 and 0002): the API under
 * /api/workspaces/:id/dashboards, the sidebar's and the workspace page's copies of them, what
 * a Dashboard that can't open says and offers, the messages from its frame, and the other
 * tabs that show a Dashboard too. The address of an open Dashboard (`?w=&d=`) is in store.ts.
 */
export type WorkspaceDashboard = WorkspaceDashboardView;
export type DashboardInput = Pick<WorkspaceDashboard, "title" | "icon" | "description" | "sharedConnectorId" | "path">;

export const MAX_DASHBOARD_TITLE = 80;
export const MAX_DASHBOARD_DESCRIPTION = 500;

const api = () => client.api.workspaces[":id"].dashboards;
const workspaceParam = (workspaceId: string) => ({ param: { id: encodeURIComponent(workspaceId) } });
const oneParam = (workspaceId: string, idOrSlug: string) => ({ param: { id: encodeURIComponent(workspaceId), dashboardId: encodeURIComponent(idOrSlug) } });

/** By its id or its slug, as the person sees it, with their own status. */
export async function getDashboard(workspaceId: string, idOrSlug: string): Promise<WorkspaceDashboard> {
	return (await unwrap(api()[":dashboardId"].$get(oneParam(workspaceId, idOrSlug)), "The dashboard could not load.")).dashboard;
}

export async function createDashboard(workspaceId: string, input: DashboardInput): Promise<WorkspaceDashboard> {
	const { dashboard } = await unwrap(api().$post({ ...workspaceParam(workspaceId), json: input }), "The dashboard could not be added.");
	rememberDashboard(workspaceId, dashboard);
	return dashboard;
}

/** Only the fields given change. The slug stays, so links to it keep working. */
export async function updateDashboard(workspaceId: string, idOrSlug: string, changes: Partial<DashboardInput>): Promise<WorkspaceDashboard> {
	const { dashboard } = await unwrap(api()[":dashboardId"].$patch({ ...oneParam(workspaceId, idOrSlug), json: changes }), "The dashboard could not be saved.");
	rememberDashboard(workspaceId, dashboard);
	return dashboard;
}

/** The Workspace's chats stay, those from this Dashboard too. */
export async function deleteDashboard(workspaceId: string, dashboardId: string): Promise<void> {
	await unwrap(api()[":dashboardId"].$delete(oneParam(workspaceId, dashboardId)), "The dashboard could not be deleted.");
	forgetDashboard(workspaceId, dashboardId);
}

/** A launch URL for the frame, good once for 60 seconds, or why the Dashboard can't open for this person now. */
export async function launchDashboard(workspaceId: string, idOrSlug: string): Promise<DashboardLaunchResult> {
	return unwrap(api()[":dashboardId"].launch.$post(oneParam(workspaceId, idOrSlug)), "The dashboard could not open.");
}

/** The sidebar's row of a Dashboard. */
export function sidebarItem(dashboard: WorkspaceDashboardSidebarItem): WorkspaceDashboardSidebarItem {
	return { id: dashboard.id, slug: dashboard.slug, title: dashboard.title, icon: dashboard.icon, sharedConnectorId: dashboard.sharedConnectorId, path: dashboard.path };
}

/** The list with `item` in place of the one with its id, or added last: the server lists them oldest first. */
export function withDashboard<T extends { id: string }>(list: readonly T[], item: T): T[] {
	return list.some((each) => each.id === item.id) ? list.map((each) => (each.id === item.id ? item : each)) : [...list, item];
}

export function withoutDashboard<T extends { id: string }>(list: readonly T[], id: string): T[] {
	return list.filter((each) => each.id !== id);
}

/**
 * A Dashboard added or changed on this page: the sidebar's tree and the workspace kept in
 * memory (cache.ts) show it at once, before either is read again.
 */
export function rememberDashboard(workspaceId: string, dashboard: WorkspaceDashboard) {
	const summary = workspaceById(workspaceId);
	if (summary) setSidebarDashboards(workspaceId, withDashboard(summary.dashboards, sidebarItem(dashboard)));
	const cached = peekWorkspace(workspaceId);
	if (cached) writeWorkspace({ ...cached, dashboards: withDashboard(cached.dashboards, dashboard) });
}

/** A Dashboard deleted on this page: it leaves the sidebar and the workspace in memory. */
export function forgetDashboard(workspaceId: string, dashboardId: string) {
	const summary = workspaceById(workspaceId);
	if (summary) setSidebarDashboards(workspaceId, withoutDashboard(summary.dashboards, dashboardId));
	const cached = peekWorkspace(workspaceId);
	if (cached) writeWorkspace({ ...cached, dashboards: withoutDashboard(cached.dashboards, dashboardId) });
}

/**
 * What a Dashboard that can't open says, and the one thing that opens it: sign in to its
 * Connector, turn the Connector on, or try again. A Connector that Frappe takes only for its
 * MCP tools (`scope_restricted`) has nothing to do here: the page offers its site instead.
 */
export type BlockedAction = "sign-in" | "turn-on" | "retry" | null;
export function blockedCopy(reason: DashboardLaunchBlockReason, connectorName: string): { title: string; body: string; action: BlockedAction; actionLabel: string } {
	switch (reason) {
		case "not_connected":
			return {
				title: `Connect ${connectorName} to see this dashboard`,
				body: `Sign in with your own Frappe account to allow ${brandName.value} to access site pages and tools as you.`,
				action: "sign-in",
				actionLabel: `Sign in to ${connectorName}`,
			};
		case "needs_sign_in":
			return {
				title: `Sign in to ${connectorName} again`,
				body: dashboardSignInMessage(brandName.value),
				action: "sign-in",
				actionLabel: `Sign in to ${connectorName}`,
			};
		case "disabled":
			return {
				title: `${connectorName} is turned off`,
				body: `You turned ${connectorName} off in this workspace. Turn it on to see this dashboard.`,
				action: "turn-on",
				actionLabel: "Turn on connector",
			};
		case "scope_restricted":
			return {
				title: `${connectorName} can't show this dashboard here`,
				body: restrictedDashboardMessage(connectorName),
				action: null,
				actionLabel: "",
			};
		case "error":
		case "connected":
			return { title: "This dashboard could not open", body: `${connectorName} could not be reached. Try again.`, action: "retry", actionLabel: "Try again" };
	}
}

/**
 * A path from the frame, as the page keeps it: the path, query and hash on the Frappe site,
 * starting with one /. Anything else (another site's address, `//host`, not text) is null.
 */
function stripControl(text: string) {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f) out += text[i];
	}
	return out;
}

export function framePath(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const text = stripControl(value).trim();
	if (!text.startsWith("/") || /^\/[/\\]/.test(text)) return null;
	return text.slice(0, MAX_DASHBOARD_PATH);
}

/** The current path as a chat turn sends it: the server takes MAX_DASHBOARD_CURRENT_PATH characters at most. */
export function contextPath(path: string | null | undefined) {
	return path ? path.slice(0, MAX_DASHBOARD_CURRENT_PATH) : undefined;
}

/** What the Dashboard's frame says to the page (server/embed/), or null for any other message. */
export type FrameMessage = { kind: "route"; path: string } | { kind: "auth"; reason: DashboardLaunchBlockReason };
const REASONS: readonly DashboardLaunchBlockReason[] = ["connected", "not_connected", "needs_sign_in", "disabled", "error", "scope_restricted"];

/**
 * A message from the frame, only from the embed host's origin and, once the frame is known,
 * from the frame itself: a page on another site, or another frame, says nothing here.
 */
export function frameMessage(event: Pick<MessageEvent, "origin" | "source" | "data">, embedOrigin: string | null, frame: Window | null | undefined): FrameMessage | null {
	if (!embedOrigin || event.origin !== embedOrigin) return null;
	if (frame && event.source !== frame) return null;
	const data: unknown = event.data;
	if (!isRecord(data)) return null;
	if (data.type === DASHBOARD_ROUTE_MESSAGE) {
		const path = framePath(data.path);
		return path ? { kind: "route", path } : null;
	}
	if (data.type === DASHBOARD_AUTH_REQUIRED_MESSAGE) {
		const reason = REASONS.find((each) => each === data.reason) ?? "needs_sign_in";
		return { kind: "auth", reason: reason === "connected" ? "needs_sign_in" : reason };
	}
	return null;
}

/**
 * The embed host keeps one session for each browser, so the newest launch decides which
 * Frappe site its frames show (ADR 0002, rule 7). Each tab that launches a Dashboard says so
 * on this channel; a tab that shows a Dashboard of another site pauses its frame, which would
 * now load pages of the wrong site. A Dashboard of the same site goes on: its frames still work.
 */
export const DASHBOARD_EMBED_CHANNEL = "ponder:dashboard-embed";
export type DashboardEmbedMessage = { type: "launched"; frappeOrigin: string; tabId: string };

type Channel = Pick<BroadcastChannel, "postMessage" | "close" | "addEventListener">;

function openChannel(): Channel | null {
	try {
		return typeof BroadcastChannel === "function" ? new BroadcastChannel(DASHBOARD_EMBED_CHANNEL) : null;
	} catch {
		return null;
	}
}

function isEmbedMessage(value: unknown): value is DashboardEmbedMessage {
	return isRecord(value) && value.type === "launched" && typeof value.frappeOrigin === "string" && typeof value.tabId === "string";
}

/**
 * This tab's part: `launched` when it opens a Dashboard of a site (it stops being paused, and
 * tells the others), `release` when it no longer shows one. Without BroadcastChannel nothing
 * is told or heard, and the tab is never paused.
 */
export function createEmbedCoordinator(open: () => Channel | null = openChannel, tabId: string = crypto.randomUUID()) {
	const channel = open();
	const paused = ref(false);
	const frappeOrigin = ref<string | null>(null);
	channel?.addEventListener("message", (event) => {
		const data: unknown = (event as MessageEvent).data;
		if (!isEmbedMessage(data) || data.tabId === tabId || !frappeOrigin.value) return;
		if (data.frappeOrigin !== frappeOrigin.value) paused.value = true;
	});
	return {
		tabId,
		paused: readonly(paused),
		frappeOrigin: readonly(frappeOrigin),
		launched(origin: string) {
			frappeOrigin.value = origin;
			paused.value = false;
			channel?.postMessage({ type: "launched", frappeOrigin: origin, tabId } satisfies DashboardEmbedMessage);
		},
		release() {
			frappeOrigin.value = null;
			paused.value = false;
		},
		close() {
			channel?.close();
		},
	};
}
export type EmbedCoordinator = ReturnType<typeof createEmbedCoordinator>;

let thisTab: EmbedCoordinator | undefined;
/** This tab's coordinator, made the first time a Dashboard opens. */
export function embedTabs() {
	thisTab ??= createEmbedCoordinator();
	return thisTab;
}
