import type { Page } from "@playwright/test";
import { chat, expect, test } from "../fixtures.ts";

test.beforeEach(async ({ person, page }) => {
	void person;
	await page.goto("/");
});

const row = (page: Page, title: string) => page.locator('[data-slot="thread-list"] [data-slot="sidebar-item"]').filter({ hasText: title });

async function startChat(page: Page, text: string) {
	await page.getByRole("button", { name: "New chat" }).click();
	await chat.send(page, text);
	await chat.idle(page);
	await expect(row(page, text)).toBeVisible();
}

async function moveToTrash(page: Page, title: string) {
	await row(page, title).hover();
	await row(page, title).getByRole("button", { name: `Actions for “${title}”` }).click();
	await page.getByRole("menuitem", { name: "Move to trash" }).click();
	await expect(row(page, title)).toHaveCount(0);
}

test("a chat moved to the trash leaves the sidebar at once, and Undo brings it back", async ({ page }) => {
	await startChat(page, "Plan the spring garden");
	await moveToTrash(page, "Plan the spring garden");
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(row(page, "Plan the spring garden")).toBeVisible();
});

test("Settings, Trash restores a chat, deletes one for good, and empties the rest", async ({ page }) => {
	const titles = ["Quarterly sales review", "Office move checklist", "Supplier contract notes"];
	for (const title of titles) await startChat(page, title);
	for (const title of titles) await moveToTrash(page, title);

	await page.getByRole("button", { name: /Ponder Chat/ }).first().click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	const settings = page.getByRole("dialog", { name: "Settings" });
	await settings.getByRole("tab", { name: "Trash" }).click();
	const trashed = (title: string) => settings.getByRole("listitem").filter({ hasText: title });
	for (const title of titles) await expect(trashed(title)).toContainText(/Deleted for good in/);

	await trashed("Quarterly sales review").getByRole("button", { name: "Restore" }).click();
	await expect(trashed("Quarterly sales review")).toHaveCount(0);
	await expect(row(page, "Quarterly sales review")).toBeVisible();

	await settings.getByRole("button", { name: "Actions for Office move checklist" }).click();
	await page.getByRole("menuitem", { name: "Delete for good" }).click();
	await page.getByRole("dialog", { name: "Delete this chat for good?" }).getByRole("button", { name: "Delete" }).click();
	await expect(trashed("Office move checklist")).toHaveCount(0);

	await settings.getByRole("button", { name: "Empty trash" }).click();
	await page.getByRole("dialog", { name: "Empty the trash?" }).getByRole("button", { name: "Empty trash" }).click();
	await expect(settings.getByText("The trash is empty")).toBeVisible();
	await expect(settings.getByRole("button", { name: "Empty trash" })).toHaveCount(0);
});
