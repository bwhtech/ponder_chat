import { addConnector, FRAPPE } from "../dashboards.ts";
import { createWorkspace } from "../workspaces.ts";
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
	await expect(button("Change workspace icon").locator('[data-icon="target"]')).toBeVisible();
	await button("Chats").click();
	await expect(page.locator('[data-slot="workspace-tree-item"]').filter({ hasText: name }).locator('[data-icon="target"]')).toBeVisible();
});

test("choose an icon in the dashboard sheet without losing the title or page", async ({ page, person }) => {
	void person;
	const workspace = await createWorkspace(page, "Inventory");
	await addConnector(page, workspace.id, "Warehouse", FRAPPE);
	await page.goto(`/?w=${workspace.slug}`);
	await page.locator('[data-slot="workspace-dashboards"] [data-slot="workspace-add-dashboard"]').getByRole("button", { name: "Add dashboard" }).click();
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
