import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { expect, jsonOf, test } from "../fixtures.ts";
import { addConnector, addDashboard, dashboardPage, FRAPPE, NOT_FRAPPE, popupClosed } from "../dashboards.ts";
import { addChats, createWorkspace, newPerson, openToEveryone, workspacePage as ws } from "../workspaces.ts";

/**
 * Workspace Dashboards (GLOSSARY.md, docs/adr/0001): editors add, change and remove them from
 * the workspace's page, with the checks that the server makes; and /admin sees the
 * Dashboards of a workspace open to everyone, but only a count for private ones. Who sees a
 * Dashboard, and as whom, is in workspace-dashboards-access.spec.ts; the frame itself is in
 * workspace-dashboards-frame.spec.ts.
 */
/** Adds a Dashboard: the empty section's own row, or the button beside the heading once there is one. */
const addButton = (page: Page) => ws.dashboards(page).getByRole("button", { name: "Add dashboard", exact: true });
const dashboardRows = (page: Page) => ws.dashboards(page).getByRole("listitem");
const formError = (page: Page) => page.locator('[data-slot="dashboard-form-error"]');
/** The sidebar's row of a workspace: other tests' workspaces open to everyone show there too. */
const sidebarRow = (page: Page, name: string) => page.locator('[data-slot="workspace-tree-item"]', { hasText: name });
/** Opens the ⋯ menu of the sidebar's row of that name, a workspace's or a Dashboard's. */
async function openRowMenu(page: Page, name: string) {
	const actions = page.getByRole("button", { name: `Actions for “${name}”` });
	await page.locator('[data-slot="workspace-rows"] [data-slot="sidebar-item"]').filter({ has: actions }).hover();
	await page
		.locator('[data-slot="workspace-rows"]')
		.getByRole("button", { name: `Actions for “${name}”` })
		.click();
}

test("an editor adds a Dashboard, connecting its Frappe site on the way, renames it and deletes it", async ({ page, person, db }) => {
	void person;
	const workspace = await createWorkspace(page, "Revenue desk");
	// An API-key Connector, and an OAuth one that is no Frappe site: a Dashboard can't use either.
	await addConnector(page, workspace.id, "Shop Key", `${e2e.mcpUrl}/key/mcp`, "headers");
	await addConnector(page, workspace.id, "Plain OAuth", NOT_FRAPPE);

	// The Dashboards section is empty, with the one button that adds the first.
	await page.goto(`/?w=${workspace.slug}`);
	await expect(ws.dashboards(page).getByRole("button")).toHaveCount(1);
	await expect(addButton(page)).toBeVisible();
	await expect(dashboardRows(page)).toHaveCount(0);

	const dialog = page.getByRole("dialog", { name: "Add dashboard" });
	await test.step("Only OAuth Connectors are offered, and a site that is not Frappe is refused", async () => {
		await addButton(page).click();
		const connector = dialog.getByRole("combobox", { name: "Connector" });
		await expect(connector).toHaveText(`Plain OAuth · ${new URL(e2e.mcpNotFrappeUrl).host}`);
		await connector.click();
		await expect(page.getByRole("option")).toHaveText([`Plain OAuth · ${new URL(e2e.mcpNotFrappeUrl).host}`]);
		await page.getByRole("option").click();
		await dialog.getByLabel("Title").fill("Sales");
		await dialog.getByLabel("Page").fill("/insights/sales");
		await dialog.getByRole("button", { name: "Add dashboard" }).click();
		await expect(formError(page)).toHaveText("The connector's site did not answer as a Frappe site. Check that the connector is on a Frappe site.");
	});

	await test.step("Connect a Frappe site from the form: an API-key server is refused, an OAuth one is added and signed in to", async () => {
		await dialog.locator('[data-slot="dashboard-connect-site"]').click();
		const connect = page.getByRole("dialog", { name: "Connect a Frappe site" });
		await connect.getByLabel("Server URL").fill(`${e2e.mcpUrl}/key/mcp`);
		await expect(connect.getByText(/doesn't sign in with OAuth/)).toBeVisible();
		await expect(connect.getByRole("button", { name: "Add connector", exact: true })).toBeDisabled();
		await connect.getByLabel("Server URL").fill(FRAPPE);
		await expect(connect.getByText(/Uses sign-in\./)).toBeVisible();
		await connect.getByLabel("Name").fill("Insights");
		await connect.getByRole("button", { name: "Add connector", exact: true }).click();
		await expect(page.getByText("Insights added")).toBeVisible();
		const signedIn = popupClosed(page);
		await page.getByRole("button", { name: "Authenticate now" }).click();
		await signedIn;
		// Back on the form, with the new Connector chosen.
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole("combobox", { name: "Connector" })).toHaveText(`Insights · ${new URL(e2e.mcpOAuthUrl).host}`);
	});

	await test.step("A page on another site is refused; the Dashboard is added and shows everywhere", async () => {
		await dialog.getByLabel("Page").fill("https://example.com/insights/sales");
		await dialog.getByRole("button", { name: "Add dashboard" }).click();
		await expect(formError(page)).toHaveText("That address is on another site. Enter a page of the connector's own site.");
		await dialog.getByLabel("Page").fill(`${e2e.mcpOAuthUrl}/insights/sales?range=q4`);
		await dialog.getByRole("button", { name: "Add dashboard" }).click();
		await expect(dialog).toHaveCount(0);

		await expect(dashboardRows(page)).toHaveCount(1);
		await expect(dashboardRows(page).first()).toContainText("Sales");
		await expect(dashboardRows(page).first()).toHaveAttribute("data-status", "connected");
		const tree = sidebarRow(page, "Revenue desk").locator('[data-slot="workspace-tree"]');
		await expect(tree).toBeVisible();
		await expect(tree.locator('[data-slot="workspace-tree-dashboard"]')).toHaveText(["Sales"]);
	});

	await test.step("A rename keeps the Dashboard's address", async () => {
		await dashboardRows(page).first().locator('[data-slot="dashboard-open"]').click();
		await expect(page).toHaveURL(/[?&]d=sales(&|$)/);
		await dashboardPage.signedIn(page);
		await expect(page.locator('[data-slot="dashboard-menu"]')).toHaveCount(0);
		await openRowMenu(page, "Sales");
		await page.getByRole("menuitem", { name: "Edit" }).press("Enter");
		const edit = page.getByRole("dialog", { name: "Edit dashboard" });
		await expect(edit.getByLabel("Page")).toHaveValue("/insights/sales?range=q4");
		await edit.getByLabel("Title").fill("Sales overview");
		await edit.getByRole("button", { name: "Save" }).click();
		await expect(edit).toHaveCount(0);
		await expect(page.locator('[data-slot="dashboard-breadcrumb"]')).toContainText("Sales overview");
		await expect(sidebarRow(page, "Revenue desk").locator('[data-slot="workspace-tree-dashboard"]')).toHaveText(["Sales overview"]);
		await page.reload();
		await expect(page).toHaveURL(/[?&]d=sales(&|$)/);
		await expect(page.locator('[data-slot="dashboard-breadcrumb"]')).toContainText("Sales overview");
	});

	await test.step("The Connector can't be removed while the Dashboard uses it", async () => {
		const { workspace: detail } = await jsonOf<{ workspace: { connectors: { id: string; name: string }[] } }>(await page.request.get(`/api/workspaces/${workspace.id}`));
		const insights = detail.connectors.find((each) => each.name === "Insights")!;
		const removed = await page.request.delete(`/api/workspaces/${workspace.id}/connectors/${insights.id}`, { headers: { origin: e2e.baseUrl } });
		expect(removed.status()).toBe(400);
		expect(await removed.text()).toMatch(/1 dashboard/i);
	});

	await test.step("Deleting the Dashboard keeps the workspace's chats", async () => {
		const [chatId] = await addChats(db, person.id, workspace.id, 1);
		await openRowMenu(page, "Sales overview");
		await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
		await page.getByRole("dialog", { name: "Delete this dashboard?" }).getByRole("button", { name: "Delete" }).press("Enter");
		await expect(page).toHaveURL(new RegExp(`[?&]w=${workspace.slug}$`));
		await expect(dashboardRows(page)).toHaveCount(0);
		await expect(sidebarRow(page, "Revenue desk").locator('[data-slot="workspace-tree"]')).toHaveCount(0);
		const thread = await page.request.get(`/api/threads/${chatId}`);
		expect(thread.ok()).toBe(true);
	});
});

test("the sidebar's menus add, edit and delete a Dashboard, and the open workspace page follows", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Warehouse");
	await page.goto(`/?w=${workspace.slug}`);
	await expect(addButton(page)).toBeVisible();
	const row = sidebarRow(page, "Warehouse");
	const treeRow = row.locator('[data-slot="workspace-tree-dashboard"]');

	await test.step("Add, with a Frappe site connected on the way: the page lists both", async () => {
		await openRowMenu(page, "Warehouse");
		await page.getByRole("menuitem", { name: "Add dashboard" }).click();
		const dialog = page.getByRole("dialog", { name: "Add dashboard" });
		await dialog.getByRole("button", { name: "Connect a Frappe site" }).click();
		const connect = page.getByRole("dialog", { name: "Connect a Frappe site" });
		await connect.getByLabel("Server URL").fill(FRAPPE);
		await expect(connect.getByText(/Uses sign-in\./)).toBeVisible();
		await connect.getByLabel("Name").fill("Stock site");
		await connect.getByRole("button", { name: "Add connector", exact: true }).click();
		await page.getByRole("button", { name: "Done" }).click();
		await dialog.getByLabel("Title").fill("Stock levels");
		await dialog.getByLabel("Page").fill("/insights/stock");
		await dialog.getByRole("button", { name: "Add dashboard" }).click();
		await expect(treeRow).toHaveText(["Stock levels"]);
		await expect(dashboardRows(page)).toContainText(["Stock levels"]);
		await expect(ws.about(page).getByText("Stock site")).toBeVisible();
	});

	await test.step("Edit, then Delete", async () => {
		await openRowMenu(page, "Stock levels");
		await page.getByRole("menuitem", { name: "Edit" }).click();
		const edit = page.getByRole("dialog", { name: "Edit dashboard" });
		await expect(edit.getByLabel("Page")).toHaveValue("/insights/stock");
		await edit.getByLabel("Title").fill("Stock by warehouse");
		await edit.getByRole("button", { name: "Save" }).click();
		await expect(treeRow).toHaveText(["Stock by warehouse"]);
		await expect(dashboardRows(page)).toContainText(["Stock by warehouse"]);

		await openRowMenu(page, "Stock by warehouse");
		await page.getByRole("menuitem", { name: "Delete" }).click();
		await page.getByRole("dialog", { name: "Delete this dashboard?" }).getByRole("button", { name: "Delete" }).click();
		await expect(treeRow).toHaveCount(0);
		await expect(dashboardRows(page)).toHaveCount(0);
		await expect(page).toHaveURL(new RegExp(`[?&]w=${workspace.slug}$`));
	});
});

test("a dashboard icon follows the dashboard across the workspace, sidebar, header and chat until reset", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Fulfilment");
	await addConnector(page, workspace.id, "Orders", FRAPPE);
	await page.goto(`/?w=${workspace.slug}`);
	await addButton(page).click();
	const form = page.locator('[data-slot="dashboard-form"]');
	const choose = form.getByRole("button", { name: "Choose dashboard icon" });
	await form.getByLabel("Title").fill("Shipments");
	await form.getByLabel("Page").fill("/app/shipments");
	await choose.click();
	const search = page.getByRole("combobox", { name: "Search icons" });
	await search.fill("truck");
	await expect(page.getByRole("option", { name: "truck", exact: true })).toBeVisible();
	await search.press("Enter");
	await expect(form.getByLabel("Page")).toHaveValue("/app/shipments");
	await form.getByRole("button", { name: "Add dashboard" }).click();
	const tree = sidebarRow(page, "Fulfilment").locator('[data-slot="workspace-tree-dashboard"]');
	await expect(dashboardRows(page).locator('[data-icon="truck"]')).toBeVisible();
	await expect(tree.locator('[data-icon="truck"]')).toBeVisible();
	await tree.click();
	const crumb = page.locator('[data-slot="dashboard-breadcrumb"]');
	await expect(crumb.locator('[data-icon="truck"]')).toBeVisible();
	await dashboardPage.chatToggle(page).click();
	await expect(dashboardPage.drawer(page).locator('[data-icon="truck"]')).toBeVisible();
	await dashboardPage.chatToggle(page).click();
	async function editIcon() {
		await openRowMenu(page, "Shipments");
		await page.getByRole("menuitem", { name: "Edit" }).press("Enter");
		await choose.press("Enter");
	}
	await editIcon();
	await expect(page.getByRole("option", { name: "truck", exact: true })).toHaveAttribute("aria-selected", "true");
	await page.getByRole("option", { name: "package", exact: true }).click();
	await form.getByRole("button", { name: "Save" }).click();
	await expect(tree.locator('[data-icon="package"]')).toBeVisible();
	await page.reload();
	await expect(crumb.locator('[data-icon="package"]')).toBeVisible();
	await editIcon();
	await page.getByRole("button", { name: "Reset to default" }).click();
	await form.getByRole("button", { name: "Save" }).click();
	await expect(form).toHaveCount(0);
	await page.reload();
	await expect(tree).toHaveText("Shipments");
	await expect(tree.locator("[data-icon]")).toHaveCount(0);
});

test("/admin sees the Dashboards of a workspace open to everyone, and only a count of private ones", async ({ page, admin, browser, db, fake }) => {
	// Names of this test's own: other runs' workspaces open to everyone show on the same page.
	const tag = admin.id.slice(0, 6);
	const open = await createWorkspace(page, `Company metrics ${tag}`);
	await openToEveryone(page, open.id);
	const openConnector = await addConnector(page, open.id, "Company Insights", FRAPPE);
	const openDashboard = await addDashboard(page, open.id, { title: `Company KPIs ${tag}`, sharedConnectorId: openConnector.id, path: "/insights/company-kpis" });
	const renamed = await page.request.patch(`/api/workspaces/${open.id}/dashboards/${openDashboard.id}`, {
		data: { title: `Company KPIs 2027 ${tag}` },
		headers: { origin: e2e.baseUrl },
	});
	expect(renamed.ok(), await renamed.text()).toBe(true);
	const removed = await page.request.delete(`/api/workspaces/${open.id}/dashboards/${openDashboard.id}`, { headers: { origin: e2e.baseUrl } });
	expect(removed.ok(), await removed.text()).toBe(true);
	await addDashboard(page, open.id, { title: `Company pipeline ${tag}`, sharedConnectorId: openConnector.id, path: "/insights/pipeline" });

	const owner = await newPerson(browser, db, fake, "private dashboards");
	try {
		const secret = await createWorkspace(owner.page, "Private payroll");
		const secretConnector = await addConnector(owner.page, secret.id, "Payroll Insights", FRAPPE);
		await addDashboard(owner.page, secret.id, { title: "Secret salaries", sharedConnectorId: secretConnector.id, path: "/desk/salary-slips-secret" });

		const report = await page.request.get("/api/admin/workspaces");
		expect(report.ok()).toBe(true);
		const text = await report.text();
		const body = JSON.parse(text) as { org: { name: string; dashboards: { title: string }[] }[]; private: { dashboardCount: number } };
		expect(body.org.find((each) => each.name === `Company metrics ${tag}`)?.dashboards.map((each) => each.title)).toEqual([`Company pipeline ${tag}`]);
		expect(body.private.dashboardCount).toBeGreaterThanOrEqual(1);
		for (const leak of ["Secret salaries", "salary-slips-secret", "Private payroll", "Payroll Insights", "/insights/pipeline", "127.0.0.1"]) expect(text).not.toContain(leak);

		await page.goto("/admin/workspaces");
		await expect(page.locator('[data-slot="org-workspace-dashboards"]', { hasText: `Company pipeline ${tag}` })).toBeVisible();
		await expect(page.locator("body")).not.toContainText("Secret salaries");

		const events = await db<{ action: string; after: { title?: string } | null; before: { title?: string } | null }[]>`
			select action, before, after from admin_events where actor_id = ${admin.id} and action like '%-workspace-dashboard' order by id`;
		expect(events.map((each) => each.action)).toEqual(["add-workspace-dashboard", "update-workspace-dashboard", "remove-workspace-dashboard", "add-workspace-dashboard"]);
		expect(JSON.stringify(events)).not.toContain("/insights/");
		const ownerEvents = await db`select 1 from admin_events where actor_id = ${owner.person.id} and action like '%-workspace-dashboard'`;
		expect(ownerEvents).toHaveLength(0);

		await page.goto(`/admin/activity?person=${encodeURIComponent(admin.id)}`);
		await expect(page.getByText(`Added the Dashboard “Company KPIs ${tag}” to`).first()).toBeVisible();
		await expect(page.getByText(`Edited the Dashboard “Company KPIs 2027 ${tag}” in`).first()).toBeVisible();
		await expect(page.getByText(`Removed the Dashboard “Company KPIs 2027 ${tag}” from`).first()).toBeVisible();
	} finally {
		await owner.context.close();
	}
});
