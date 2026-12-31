import { addConnector, addDashboard, dashboardHref, FRAPPE } from "../dashboards.ts";
import { createWorkspace, workspacePage as ws } from "../workspaces.ts";
import { expect, test } from "../fixtures.ts";

test("choose an icon in the phone sheet without losing the workspace draft", async ({ page, person }) => {
	await page.goto("/");
	const button = (label: string) => page.getByRole("button", { name: label, exact: true });
	await button("Chats").click();
	await button("New workspace").click();
	const name = `Design ${person.id.slice(0, 6)}`;
	await page.getByLabel("Name", { exact: true }).fill(name);
	await button("Choose workspace icon").click();
	await page.getByRole("option", { name: "target", exact: true }).click();
	await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
	await button("Create workspace").click();
	// On a phone the header's icon is not a button: it changes from the ⋯ menu.
	const header = page.locator('[data-slot="chat-header"]');
	await expect(header.locator('[data-icon="target"]')).toBeVisible();
	await button("Workspace actions").click();
	await page.getByRole("menuitem", { name: "Change icon" }).click();
	await page.getByRole("option", { name: "rocket", exact: true }).click();
	await expect(header.locator('[data-icon="rocket"]')).toBeVisible();
	await button("Chats").click();
	await expect(page.locator('[data-slot="workspace-tree-item"]').filter({ hasText: name }).locator('[data-icon="rocket"]')).toBeVisible();
});

test("choose an icon in the dashboard sheet without losing the title or page", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Inventory");
	await addConnector(page, workspace.id, "Warehouse", FRAPPE);
	await page.goto(`/?w=${workspace.slug}`);
	await ws.dashboards(page).getByRole("button", { name: "Add dashboard", exact: true }).click();
	const form = page.locator('[data-slot="dashboard-form"]');
	await form.getByLabel("Title").fill("Reorder levels");
	await form.getByLabel("Page").fill("/app/items");
	await form.getByRole("button", { name: "Choose dashboard icon" }).click();
	await page.getByRole("option", { name: "target", exact: true }).click();
	await expect(form.getByLabel("Title")).toHaveValue("Reorder levels");
	await expect(form.getByLabel("Page")).toHaveValue("/app/items");
	await form.getByRole("button", { name: "Add dashboard" }).click();
	await expect(form).toHaveCount(0);
	await page.getByRole("button", { name: "Chats", exact: true }).click();
	await expect(page.locator('[data-slot="workspace-tree-dashboard"]').filter({ hasText: "Reorder levels" }).locator('[data-icon="target"]')).toBeVisible();
});

test("a phone edits a dashboard from its header, and adds one from the sheet, which closes", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Returns desk");
	const connector = await addConnector(page, workspace.id, "Warehouse", FRAPPE);
	const dashboard = await addDashboard(page, workspace.id, { title: "Returns", sharedConnectorId: connector.id, path: "/insights/returns" });
	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	await page.getByRole("button", { name: "Dashboard actions" }).click();
	await page.getByRole("menuitem", { name: "Edit" }).click();
	await expect(page.locator('[data-slot="dashboard-form"]').getByLabel("Title")).toHaveValue("Returns");
	await page.keyboard.press("Escape");

	await page.getByRole("button", { name: "Chats", exact: true }).click();
	const sheet = page.locator('[data-slot="workspace-rows"]');
	await sheet.getByRole("button", { name: "Actions for “Returns desk”" }).click();
	await page.getByRole("menuitem", { name: "Add dashboard" }).click();
	await expect(page.locator('[data-slot="dashboard-form"]').getByLabel("Title")).toHaveValue("");
	await expect(sheet).toHaveCount(0);
});
