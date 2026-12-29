import { expect, test } from "../fixtures.ts";
import { createWorkspace } from "../workspaces.ts";

test("the sidebar hides to 0px, survives a reload, and reopens from the header or shortcut", async ({ page, person }) => {
	void person;
	await page.goto("/");
	const slot = page.locator('[data-slot="sidebar-slot"]');
	const expand = page.locator('[data-slot="sidebar-expand"]');

	await expect(slot).toHaveCSS("width", "256px");
	await expect(page.getByRole("button", { name: "New chat" })).toHaveCount(1);
	await page.locator('[data-slot="sidebar-collapse"]').click();
	await expect(slot).toHaveCSS("width", "0px");
	await expect(expand).toBeVisible();
	await expect(page.getByRole("button", { name: "New chat" })).toHaveCount(1);

	await page.reload();
	await expect(slot).toHaveCSS("width", "0px");
	await expect(expand).toBeVisible();

	await expand.click();
	await expect(slot).toHaveCSS("width", "256px");

	const modifier = process.platform === "darwin" ? "Meta" : "Control";
	await page.keyboard.press(`${modifier}+KeyB`);
	await expect(slot).toHaveCSS("width", "0px");
	await page.keyboard.press(`${modifier}+KeyB`);
	await expect(slot).toHaveCSS("width", "256px");
});

test("collapsed header controls stay clear of the chat title on narrow desktops", async ({ page, person }) => {
	void person;
	await page.setViewportSize({ width: 768, height: 800 });
	await page.goto("/");
	await page.locator('[data-slot="sidebar-collapse"]').click();
	await expect(page.locator('[data-slot="sidebar-slot"]')).toHaveCSS("width", "0px");

	const controlsBox = await page.locator('[data-slot="sidebar-header-controls"]').boundingBox();
	const headingBox = await page.locator('[data-slot="chat-header"] .scroll-gutter-match').boundingBox();
	expect(controlsBox).not.toBeNull();
	expect(headingBox).not.toBeNull();
	expect(controlsBox!.x + controlsBox!.width).toBeLessThanOrEqual(headingBox!.x + 1);
});

test("a row's menu closed with the pointer leaves no focus ring on its button; closed with the keyboard, it does", async ({ page, person }) => {
	void person;
	await createWorkspace(page, "Night shift");
	await page.goto("/");
	const menuButton = page.getByRole("button", { name: "Actions for “Night shift”" });
	const ring = () => menuButton.evaluate((button) => getComputedStyle(button).boxShadow.includes("2px inset"));

	await page.locator('[data-slot="workspace-rows"]').getByRole("button", { name: "Night shift", exact: true }).hover();
	await menuButton.click();
	await expect(page.getByRole("menu")).toBeVisible();
	await page.mouse.click(700, 450);
	await expect(menuButton).toBeFocused();
	await expect(menuButton).toHaveCSS("opacity", "0");
	expect(await ring()).toBe(false);

	await page.keyboard.press("Enter");
	await expect(page.getByRole("menu")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(menuButton).toBeFocused();
	await expect(menuButton).toHaveCSS("opacity", "1");
	expect(await ring()).toBe(true);
});
