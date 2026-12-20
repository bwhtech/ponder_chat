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
