import type { FrameLocator, Page } from "@playwright/test";
import { e2e } from "./env.ts";
import { expect, jsonOf } from "./fixtures.ts";
import type { FrappeRequest } from "./mcp/frappe.ts";

/**
 * What the Dashboard tests share (workspace-dashboards*.spec.ts): Connectors and Dashboards
 * made through the API, a person's own OAuth sign-in to a Connector without its popup, and the
 * Frappe page in a Dashboard's frame, which the fake Frappe site draws (mcp/frappe.ts).
 */

/** The OAuth MCP servers of the two fake Frappe sites, the one whose tokens work for MCP only, and one that is no Frappe site. */
export const FRAPPE = `${e2e.mcpOAuthUrl}/mcp`;
export const FRAPPE_SCOPED = `${e2e.mcpOAuthUrl}/scoped/mcp`;
export const SECOND_FRAPPE = `${e2e.mcpOAuth2Url}/mcp`;
export const NOT_FRAPPE = `${e2e.mcpNotFrappeUrl}/mcp`;

const headers = { origin: e2e.baseUrl };

type Connector = { id: string; name: string };
type Dashboard = { id: string; slug: string; title: string; path: string };

/** A Connector of the workspace, as its editor adds it. */
export async function addConnector(page: Page, workspaceId: string, name: string, url: string, auth: "oauth" | "headers" = "oauth"): Promise<Connector> {
	const data = { name, url, transport: "http", auth, ...(auth === "headers" && { headerNames: ["Authorization"] }) };
	const response = await page.request.post(`/api/workspaces/${workspaceId}/connectors`, { data, headers });
	expect(response.status(), await response.text()).toBe(201);
	return (await jsonOf<{ connector: Connector }>(response)).connector;
}

/**
 * The page's person signs in to the Connector as themselves: the sign-in that the Connector's
 * popup opens, followed by the browser's own request client, which has the page's cookies. The
 * fake site's sign-in says yes at once, and makes a Frappe user of its own for it.
 */
export async function signInToConnector(page: Page, workspaceId: string, connectorId: string) {
	const started = await page.request.post(`/api/workspaces/${workspaceId}/connectors/${connectorId}/authenticate`, { data: {}, headers });
	expect(started.ok(), await started.text()).toBe(true);
	const { authorizeUrl } = await jsonOf<{ authorizeUrl: string }>(started);
	const done = await page.request.get(authorizeUrl);
	expect(done.ok(), await done.text()).toBe(true);
}

/**
 * Resolves once the sign-in popup that the page opens next has closed. Call it before the click
 * that opens the popup: the fake site's sign-in says yes at once, so the popup can open and
 * close again before the click's own wait ends.
 */
export function popupClosed(page: Page): Promise<void> {
	return page.waitForEvent("popup").then(async (popup) => {
		if (!popup.isClosed()) await popup.waitForEvent("close");
	});
}

export async function addDashboard(page: Page, workspaceId: string, input: { title: string; sharedConnectorId: string; path: string; description?: string }): Promise<Dashboard> {
	const response = await page.request.post(`/api/workspaces/${workspaceId}/dashboards`, { data: { description: "", ...input }, headers });
	expect(response.status(), await response.text()).toBe(201);
	return (await jsonOf<{ dashboard: Dashboard }>(response)).dashboard;
}

/** The person's own switch for a Workspace Connector. */
export async function turnConnector(page: Page, workspaceId: string, connectorId: string, enabled: boolean) {
	const response = await page.request.patch(`/api/workspaces/${workspaceId}/connectors/${connectorId}/connection`, { data: { enabled }, headers });
	expect(response.ok(), await response.text()).toBe(true);
}

export const dashboardHref = (workspaceSlug: string, dashboardSlug: string) => `/?w=${encodeURIComponent(workspaceSlug)}&d=${encodeURIComponent(dashboardSlug)}`;

/** The Dashboard page's parts. */
export const dashboardPage = {
	body: (page: Page) => page.locator('[data-slot="dashboard-body"]'),
	blocked: (page: Page) => page.locator('[data-slot="dashboard-blocked"]'),
	frameElement: (page: Page) => page.locator('[data-slot="dashboard-frame"]'),
	/**
	 * The Frappe page in the frame. Press its buttons and links with the keyboard
	 * (`press("Enter")`), not `click()`: the frame is another site, so Chromium draws it in a
	 * process of its own, and a mouse click lands on the frame only once Chromium has drawn it.
	 * The page can be ready before that, and a click then goes to Ponder's page and is lost.
	 * A key goes to the element that has focus, wherever it is drawn.
	 *
	 * The same goes for a menu or dialog of Ponder's that has only now opened over the frame: a
	 * click made before Chromium has drawn it goes to the frame behind, and is lost.
	 */
	frame: (page: Page): FrameLocator => page.frameLocator('[data-slot="dashboard-frame"]'),
	openInFrappe: (page: Page) => page.locator('[data-slot="dashboard-open-in-frappe"]'),
	chatToggle: (page: Page) => page.locator('[data-slot="dashboard-chat-toggle"]'),
	drawer: (page: Page) => page.locator('[data-slot="dashboard-chat-drawer"]'),

	/** Waits until the frame shows the Frappe page signed in, and gives the Frappe user it shows. */
	async signedIn(page: Page) {
		const session = dashboardPage.frame(page).locator("#session");
		await expect(session).toHaveAttribute("data-state", "ok");
		return ((await session.textContent()) ?? "").replace("Signed in as ", "");
	},

	/** What the page's call to the site answered (POST /api/method/demo.query), once it has. */
	async query(page: Page) {
		const query = dashboardPage.frame(page).locator("#query");
		await expect(query).toHaveAttribute("data-state", "200");
		return JSON.parse((await query.textContent()) ?? "{}") as { ok: boolean; user: string; site: string; path: string | null };
	},
};

/** What reached the fake Frappe site at `origin` since `since`, on paths that contain `path`. */
export async function frappeRequests(page: Page, origin: string, since: number, path = ""): Promise<FrappeRequest[]> {
	return jsonOf(await page.request.get(`${origin}/__frappe/requests?since=${since}&path=${encodeURIComponent(path)}`));
}
