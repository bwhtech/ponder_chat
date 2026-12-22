import type { Locator } from "@playwright/test";
import { expect, test } from "../fixtures.ts";
import { addChats, createWorkspace, pdfFile, uploadReady, workspacePage as ws } from "../workspaces.ts";

/**
 * Where the workspace page puts things on a phone: one column, the message box first, then the
 * chats, the Dashboards and the workspace's context; all of it reachable, and nothing to scroll
 * sideways. The wide screen's layout is in workspace-layout.spec.ts.
 */
const rect = async (locator: Locator) => (await locator.boundingBox())!;

test("on a phone, the page is one column: the message box, then the chats, the Dashboards and the context, and the end can be reached", async ({ page, person, db }) => {
	const { id, slug } = await createWorkspace(page, `Theatre lists ${person.id.slice(0, 6)}`, "Answer from the theatre lists.");
	await uploadReady(page, id, pdfFile("Monday list.pdf", "# Monday\n\nHip replacement at 09:00."));
	await uploadReady(page, id, pdfFile("Tuesday list.pdf", "# Tuesday\n\nKnee arthroscopy at 10:30."));
	await addChats(db, person.id, id, 12);
	await page.goto(`/?w=${slug}`);
	await expect(ws.chatRows(page)).toHaveCount(3);
	const [box, chats, dashboards, about] = [await rect(ws.box(page)), await rect(ws.chats(page)), await rect(ws.dashboards(page)), await rect(ws.about(page))];
	expect(box.y + box.height).toBeLessThan(chats.y);
	expect(chats.y + chats.height).toBeLessThanOrEqual(dashboards.y);
	expect(dashboards.y + dashboards.height).toBeLessThanOrEqual(about.y);
	for (const section of [dashboards, about]) expect(Math.abs(section.x - chats.x)).toBeLessThanOrEqual(1);

	await ws.scrollToEnd(page);
	expect(await ws.reachable(ws.sources(page).getByRole("button", { name: "Tuesday list.pdf", exact: true }))).toBe(true);
	const sideways = await ws.view(page).evaluate((view) => view.scrollWidth - view.clientWidth);
	expect(sideways).toBe(0);
});

test("on a phone, a new workspace's empty sections sit under the message box, each reachable, with nothing to scroll sideways", async ({ page, person }) => {
	const { slug } = await createWorkspace(page, `Clinic rota ${person.id.slice(0, 6)}`);
	await page.goto(`/?w=${slug}`);
	await expect(ws.noChats(page)).toBeVisible();

	const box = await rect(ws.box(page));
	for (const action of ["Add dashboard", "Add instructions", "Upload files", "Add connector"]) {
		const row = ws.view(page).getByRole("button", { name: action, exact: true });
		await row.scrollIntoViewIfNeeded();
		expect(await ws.reachable(row), `${action} can be reached`).toBe(true);
		await ws.view(page).evaluate((view) => view.scrollTo({ top: 0 }));
		expect((await rect(row)).y, `${action} is below the message box`).toBeGreaterThan(box.y + box.height);
	}
	const sideways = await ws.view(page).evaluate((view) => view.scrollWidth - view.clientWidth);
	expect(sideways).toBe(0);

	// The whole row is the button.
	await ws.instructions(page).getByRole("button", { name: "Add instructions", exact: true }).tap();
	await expect(page.getByRole("dialog", { name: "Instructions" })).toBeVisible();
});
