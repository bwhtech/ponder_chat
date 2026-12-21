import type { Locator } from "@playwright/test";
import { chat, expect, test } from "../fixtures.ts";
import { addChats, createSkill, createWorkspace, pdfFile, uploadReady, workspacePage as ws } from "../workspaces.ts";

/**
 * Where the workspace page puts things on a wide screen: the message box first, centred over
 * two columns (the person's chats and the Dashboards; the workspace's context beside them),
 * one column while the side panel takes the right, and nothing the box's menus cover. The
 * flow tests (workspaces.spec.ts and others) say what each part does, not where it sits; the
 * phone's layout is in workspace-layout-phone.spec.ts.
 */
const rect = async (locator: Locator) => (await locator.boundingBox())!;

test("the message box leads the page, centred over the chats and Dashboards on the left and the workspace's context on the right", async ({ page, person, db }) => {
	const { id, slug } = await createWorkspace(page, `Renal ward ${person.id.slice(0, 6)}`, "Answer from the ward's notes.");
	await uploadReady(page, id, pdfFile("Exit-site care.pdf", "# Exit-site care\n\nClean the exit site every second day."));
	await addChats(db, person.id, id, 20);
	await page.goto(`/?w=${slug}`);
	await expect(ws.chatRows(page)).toHaveCount(5);
	const [box, chats, dashboards, about] = [ws.box(page), ws.chats(page), ws.dashboards(page), ws.about(page)];
	await expect(box).toBeInViewport({ ratio: 1 });

	// The sections rise a few pixels as they come in: measured once they have settled.
	await expect.poll(async () => Math.abs((await rect(chats)).y - (await rect(about)).y)).toBeLessThan(1);
	const [boxAt, chatsAt, dashboardsAt, aboutAt] = [await rect(box), await rect(chats), await rect(dashboards), await rect(about)];
	expect(boxAt.y + boxAt.height).toBeLessThan(chatsAt.y);
	// Centred over both columns, and narrower than them.
	const middle = (chatsAt.x + aboutAt.x + aboutAt.width) / 2;
	expect(Math.abs(boxAt.x + boxAt.width / 2 - middle)).toBeLessThanOrEqual(2);
	expect(boxAt.width).toBeLessThan(aboutAt.x + aboutAt.width - chatsAt.x);
	// The Dashboards under the chats; the context to their right.
	expect(Math.abs(dashboardsAt.x - chatsAt.x)).toBeLessThanOrEqual(1);
	expect(dashboardsAt.y).toBeGreaterThan(chatsAt.y + chatsAt.height);
	expect(chatsAt.x + chatsAt.width).toBeLessThan(aboutAt.x);

	// The bottom of the page can be clicked: nothing covers the last controls.
	await ws.scrollToEnd(page);
	expect(await ws.reachable(about.getByRole("button").last())).toBe(true);
	const lastChat = ws.chatRows(page).last().getByRole("button");
	await lastChat.scrollIntoViewIfNeeded();
	expect(await ws.reachable(lastChat)).toBe(true);
});

test("the box is as wide as a chat's, so it stays in place when a question opens the chat", async ({ page, person }) => {
	const question = `Where is the box, ${person.id.slice(0, 6)}?`;
	const { slug } = await createWorkspace(page, `Box width ${person.id.slice(0, 6)}`);
	await page.goto(`/?w=${slug}`);
	const before = await rect(ws.box(page));
	await ws.field(page).fill(question);
	await ws.field(page).press("Enter");
	await expect(page).toHaveURL(/[?&]t=/);
	await expect(chat.reply(page)).toContainText(question);
	await chat.idle(page);
	const after = await rect(page.locator('[data-slot="prompt-input"]'));
	expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(2);
	expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(2);
});

test("$ opens the skills below the box, over the sections, not over the box", async ({ page, admin }) => {
	const tag = admin.id.slice(0, 6);
	const skill = `layout-${tag.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
	await createSkill(page, skill, "Check where the skills open.", `Layout skill ${tag}.`);
	const { slug } = await createWorkspace(page, `Skills menu ${tag}`);
	await page.goto(`/?w=${slug}`);
	await ws.field(page).click();
	await page.keyboard.type(`$${skill}`);
	const option = page.getByRole("listbox", { name: "Skills" }).getByRole("option").first();
	await expect(option).toBeVisible();
	const box = await rect(ws.box(page));
	expect((await rect(option)).y).toBeGreaterThan(box.y + box.height);
	expect(await ws.reachable(option)).toBe(true);
});

test("while the side panel is open the context goes under the chats, and beside them again once it closes", async ({ page, person }) => {
	const { id, slug } = await createWorkspace(page, `Food bank ${person.id.slice(0, 6)}`);
	await uploadReady(page, id, pdfFile("Shift roles and duties.pdf", "# Shift roles\n\nThe lead opens the warehouse at 8."));
	await page.goto(`/?w=${slug}`);
	const [chats, about] = [ws.chats(page), ws.about(page)];
	await expect.poll(async () => Math.abs((await rect(chats)).y - (await rect(about)).y)).toBeLessThan(1);

	await ws.sources(page).getByRole("button", { name: "Shift roles and duties.pdf", exact: true }).click();
	const panel = page.locator('[data-slot="side-panel"]');
	await expect(panel).toBeVisible();
	await expect.poll(async () => (await rect(about)).y - (await rect(chats)).y - (await rect(chats)).height).toBeGreaterThan(0);

	await panel.getByRole("button", { name: "Close" }).click();
	await expect(panel).toHaveCount(0);
	await expect.poll(async () => Math.abs((await rect(chats)).y - (await rect(about)).y)).toBeLessThan(1);
});

test("an empty workspace's sections are rows, one under the other, in the context card", async ({ page, person }) => {
	const { slug } = await createWorkspace(page, `Empty rows ${person.id.slice(0, 6)}`);
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(`/?w=${slug}`);
	const rows = ["Add instructions", "Upload files", "Add connector"].map((name) => ws.about(page).getByRole("button", { name, exact: true }));
	const [first, second, third] = [await rect(rows[0]!), await rect(rows[1]!), await rect(rows[2]!)];
	expect(second.y).toBeGreaterThan(first.y + first.height);
	expect(third.y).toBeGreaterThan(second.y + second.height);
	expect(Math.abs(first.x - second.x)).toBeLessThanOrEqual(1);
	expect(Math.abs(second.x - third.x)).toBeLessThanOrEqual(1);
});
