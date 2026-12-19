import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { expect, test } from "../fixtures.ts";
import { addConnector, addDashboard, dashboardHref, dashboardPage, FRAPPE, FRAPPE_SCOPED, popupClosed, signInToConnector, turnConnector } from "../dashboards.ts";
import { createWorkspace, newPerson, share } from "../workspaces.ts";

/**
 * Who may see a Workspace Dashboard, and as whom: each member sees it with their own sign-in
 * to its Connector, or what to fix first; only editors change it; someone outside the
 * workspace gets nothing; and a Frappe site that grants its sign-in to MCP only says why the
 * Dashboard cannot open. Adding and removing Dashboards is in workspace-dashboards.spec.ts.
 */
const dashboardRows = (page: Page) => page.locator('[data-slot="workspace-dashboards"] [data-slot="workspace-dashboard"]');

test("each member sees a Dashboard with their own sign-in, and only editors change it", async ({ page, person, browser, db, fake }) => {
	void person;
	const viewer = await newPerson(browser, db, fake, "dashboard viewer");
	const outsider = await newPerson(browser, db, fake, "dashboard outsider");
	try {
		const workspace = await createWorkspace(page, "Operations");
		const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
		await signInToConnector(page, workspace.id, connector.id);
		const dashboard = await addDashboard(page, workspace.id, { title: "Ops board", sharedConnectorId: connector.id, path: "/insights/ops" });
		await share(page, workspace.id, [{ userId: viewer.person.id, access: "ask" }]);

		await page.goto(dashboardHref(workspace.slug, dashboard.slug));
		const editorUser = await dashboardPage.signedIn(page);

		await test.step("Can ask: no Add, Edit or Delete, and the Dashboard waits for their own sign-in", async () => {
			await viewer.page.goto(`/?w=${workspace.slug}`);
			await expect(dashboardRows(viewer.page)).toHaveCount(1);
			await expect(dashboardRows(viewer.page).first()).toHaveAttribute("data-status", "not_connected");
			await expect(viewer.page.locator('[data-slot="workspace-add-dashboard"]')).toHaveCount(0);
			await expect(viewer.page.getByRole("button", { name: "Actions for “Ops board”" })).toHaveCount(0);

			await dashboardRows(viewer.page).first().locator('[data-slot="dashboard-open"]').click();
			await expect(dashboardPage.blocked(viewer.page)).toHaveAttribute("data-reason", "not_connected");
			await expect(dashboardPage.frameElement(viewer.page)).toHaveCount(0);
			await expect(viewer.page.locator('[data-slot="dashboard-menu"]')).toHaveCount(0);
			await expect(viewer.page.locator("body")).not.toContainText(editorUser);
		});

		await test.step("Signing in from the Dashboard opens it as the viewer's own Frappe user", async () => {
			const signedIn = popupClosed(viewer.page);
			await viewer.page.locator('[data-slot="dashboard-fix"]').click();
			await signedIn;
			const viewerUser = await dashboardPage.signedIn(viewer.page);
			expect(viewerUser).toMatch(/^user\d+@frappe\.test$/);
			expect(viewerUser).not.toBe(editorUser);
			expect(await dashboardPage.query(viewer.page)).toMatchObject({ ok: true, user: viewerUser, path: "/insights/ops" });
			// The editor's frame still shows the editor.
			await page.reload();
			expect(await dashboardPage.signedIn(page)).toBe(editorUser);
		});

		await test.step("Turned off, the Dashboard says so and turns it back on in one click", async () => {
			await turnConnector(viewer.page, workspace.id, connector.id, false);
			await viewer.page.reload();
			await expect(dashboardPage.blocked(viewer.page)).toHaveAttribute("data-reason", "disabled");
			await viewer.page.getByRole("button", { name: "Turn on connector" }).click();
			await dashboardPage.signedIn(viewer.page);
		});

		await test.step("Someone outside the workspace gets nothing", async () => {
			const api = await outsider.page.request.get(`/api/workspaces/${workspace.id}/dashboards/${dashboard.id}`);
			expect(api.status()).toBe(404);
			const launch = await outsider.page.request.post(`/api/workspaces/${workspace.id}/dashboards/${dashboard.id}/launch`, { headers: { origin: e2e.baseUrl } });
			expect(launch.status()).toBe(404);
			await outsider.page.goto(dashboardHref(workspace.slug, dashboard.slug));
			await expect(outsider.page.getByText("No dashboard here")).toBeVisible();
			await expect(dashboardPage.frameElement(outsider.page)).toHaveCount(0);
		});
	} finally {
		await viewer.context.close();
		await outsider.context.close();
	}
});

test("a Frappe site that takes the sign-in for MCP only says why the Dashboard can't open", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Scoped site");
	const connector = await addConnector(page, workspace.id, "Scoped Insights", FRAPPE_SCOPED);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "Restricted", sharedConnectorId: connector.id, path: "/insights/sales" });

	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	await expect(dashboardPage.blocked(page)).toHaveAttribute("data-reason", "scope_restricted");
	await expect(dashboardPage.blocked(page)).toContainText("Scoped Insights can't show this dashboard here");
	await expect(page.locator('[data-slot="dashboard-fix"]')).toHaveCount(0);
	await expect(dashboardPage.blocked(page).getByRole("link", { name: "Open in Frappe" })).toHaveAttribute("href", `${e2e.mcpOAuthUrl}/insights/sales`);
	await expect(dashboardPage.frameElement(page)).toHaveCount(0);
});
