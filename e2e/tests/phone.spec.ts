import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { chat, expect, jsonOf, test } from "../fixtures.ts";
import { addChats, createWorkspace, newPerson, share, pdfFile, uploadReady, workspacePage } from "../workspaces.ts";

const about = (page: Page) => page.locator('[data-slot="workspace-about"]');

test("chats on a phone, and finds the chat in the chat list", async ({ page, person }) => {
	void person;
	await page.goto("/");
	await chat.send(page, "Hello from a phone");
	await expect(chat.reply(page)).toContainText("You said: Hello from a phone");
	await chat.idle(page);

	// On a phone the chat list is a sheet, opened from the header.
	await page.getByRole("button", { name: "Chats", exact: true }).click();
	await expect(page.getByRole("dialog").getByText("Hello from a phone")).toBeVisible();
});

test("on a phone, a workspace's message box sits at the top above chats and sections, and asking opens the chat", async ({ page, person, db }) => {
	const tag = person.id.slice(0, 6);
	const question = `When is the exit site cleaned, ${tag}?`;
	const { id, slug } = await createWorkspace(page, `Renal ward ${tag}`);
	await uploadReady(page, id, pdfFile("Exit-site care.pdf", "# Exit-site care\n\nClean the exit site every second day."));
	await uploadReady(page, id, pdfFile("Night handover.pdf", "# Night handover\n\nCheck the exit sites at 22:00."));
	await addChats(db, person.id, id, 12);
	await page.goto(`/?w=${slug}`);
	const box = workspacePage.box(page);
	// The five newest chats; the rest open in the side panel.
	await expect(page.locator('[data-slot="workspace-chats"] li')).toHaveCount(5);
	await expect(page.locator('[data-slot="chats-browse-all"]')).toHaveText("View all 12 chats");
	await expect(about(page).locator('[data-slot="document-name"]')).toHaveCount(2);
	const boxRect = (await box.boundingBox())!;
	const chatsRect = (await page.locator('[data-slot="workspace-chats"]').boundingBox())!;
	expect(boxRect.y + boxRect.height).toBeLessThan(chatsRect.y);

	// Under the chats come the workspace's sections; at the end, the last document is reachable.
	await workspacePage.scrollToEnd(page);
	const lastDocument = about(page).locator('[data-slot="document-name"]').last();
	expect(await workspacePage.reachable(lastDocument)).toBe(true);
	await lastDocument.click();
	// The PDF opens as its drawn pages.
	await expect(page.locator('[data-slot="side-panel"]').getByRole("img", { name: "Page 1 of 2" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator('[data-slot="side-panel"]')).toHaveCount(0);

	await page.locator('[data-slot="workspace-view"]').evaluate((view) => view.scrollTo({ top: 0 }));
	await workspacePage.field(page).fill(question);
	await workspacePage.field(page).press("Enter");
	await expect(page).toHaveURL(/[?&]t=/);
	await expect(chat.reply(page)).toContainText(`You said: ${question}`);
	await chat.idle(page);
});

test("on a phone, a workspace's sections are one column under the message box, and Share opens from the people in the header", async ({ page, person }) => {
	const tag = person.id.slice(0, 6);
	const name = `Theatre lists ${tag}`;
	const { id, slug } = await createWorkspace(page, name, "Answer from the theatre lists.");
	await uploadReady(page, id, pdfFile("Monday list.pdf", "# Monday\n\nHip replacement at 09:00."));
	await uploadReady(page, id, pdfFile("Tuesday list.pdf", "# Tuesday\n\nKnee arthroscopy at 10:30."));
	await page.goto(`/?w=${slug}`);
	await expect(about(page).locator('[data-slot="document-name"]')).toHaveCount(2);
	// One column: the message box, then the chats, then the workspace's context.
	const boxRect = (await workspacePage.box(page).boundingBox())!;
	const chatsRect = (await page.locator('[data-slot="workspace-chats"]').boundingBox())!;
	const aboutRect = (await about(page).boundingBox())!;
	expect(boxRect.y + boxRect.height).toBeLessThan(chatsRect.y);
	expect(chatsRect.y + chatsRect.height).toBeLessThanOrEqual(aboutRect.y);
	expect(Math.abs(chatsRect.x - aboutRect.x)).toBeLessThanOrEqual(1);

	await workspacePage.scrollToEnd(page);
	expect(await workspacePage.reachable(about(page).locator('[data-slot="document-name"]').last())).toBe(true);
	await page.locator('[data-slot="workspace-people-trigger"]').tap();
	await page.locator('[data-slot="workspace-sharing"]').getByRole("button", { name: "Share workspace" }).tap();
	await expect(page.getByRole("dialog", { name: `Share “${name}”` })).toBeVisible();
});

test("on a phone, a new workspace's empty sections sit under the message box, each reachable, with nothing to scroll sideways", async ({ page, person }) => {
	const name = `Clinic rota ${person.id.slice(0, 6)}`;
	const { slug } = await createWorkspace(page, name);
	await page.goto(`/?w=${slug}`);
	await expect(page.locator('[data-slot="workspace-chats-empty"]')).toBeVisible();
	await expect(about(page).getByRole("heading", { level: 2 })).toHaveText(["Instructions", "Sources", "Connectors"]);

	const boxRect = (await workspacePage.box(page).boundingBox())!;
	const boxBottom = boxRect.y + boxRect.height;
	for (const action of ["Add dashboard", "Add instructions", "Upload files", "Add connector"]) {
		const row = page.locator('[data-slot="workspace-view"]').getByRole("button", { name: action, exact: true });
		await row.scrollIntoViewIfNeeded();
		expect(await workspacePage.reachable(row), `${action} can be reached`).toBe(true);
		await page.locator('[data-slot="workspace-view"]').evaluate((view) => view.scrollTo({ top: 0 }));
		const { y } = (await row.boundingBox())!;
		expect(y, `${action} is below the message box`).toBeGreaterThan(boxBottom);
	}
	const sideways = await page.locator('[data-slot="workspace-view"]').evaluate((view) => view.scrollWidth - view.clientWidth);
	expect(sideways).toBe(0);

	// The whole row is the button.
	await about(page).getByRole("button", { name: "Add instructions" }).tap();
	await expect(page.getByRole("dialog", { name: "Instructions" })).toBeVisible();
});

test("on a phone whose keyboard covers the page, as Safari on iOS does, the workspace's message box and header stay in the part above it", async ({ page, person }) => {
	const tag = person.id.slice(0, 6);
	const { slug } = await createWorkspace(page, `Keyboard ${tag}`);
	// Safari on iOS keeps the page full height under the keyboard, and reports what shows above it in
	// window.visualViewport. Chromium's keyboard does not, so the page gets the same report from the test.
	await page.addInitScript(() => {
		const events = new EventTarget();
		const state = { height: innerHeight, offsetTop: 0 };
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			value: Object.defineProperties(events, {
				height: { get: () => state.height },
				offsetTop: { get: () => state.offsetTop },
				scale: { value: 1 },
			}),
		});
		Object.assign(window, {
			showKeyboard: (height: number, offsetTop: number) => {
				Object.assign(state, { height, offsetTop });
				events.dispatchEvent(new Event("resize"));
			},
		});
	});
	await page.goto(`/?w=${slug}`);
	const box = workspacePage.box(page);
	await workspacePage.field(page).focus();
	const viewport = page.viewportSize()!;
	const visible = { top: 120, height: viewport.height - 120 - 330 };
	await page.evaluate(({ top, height }) => (window as unknown as { showKeyboard: (height: number, top: number) => void }).showKeyboard(height, top), visible);

	await expect.poll(async () => Math.round((await box.boundingBox())!.y + (await box.boundingBox())!.height)).toBeLessThanOrEqual(visible.top + visible.height);
	const header = (await page.locator('[data-slot="chat-header"]').boundingBox())!;
	expect(header.y).toBeGreaterThanOrEqual(visible.top);
	await expect(page.getByRole("heading", { name: `Keyboard ${tag}`, level: 1 })).toBeVisible();

	// The keyboard goes: the page fills the screen again.
	await page.evaluate((height) => (window as unknown as { showKeyboard: (height: number, top: number) => void }).showKeyboard(height, 0), viewport.height);
	await expect.poll(async () => Math.round((await page.locator('[data-slot="shell"]').boundingBox())!.height)).toBe(viewport.height);
});

test("an admin on a phone reaches Workspaces, Activity and Settings under More", async ({ page, admin }) => {
	void admin;
	await page.goto("/admin");
	const more = page.locator('[data-slot="mobile-nav"]').getByRole("button", { name: "More" });
	for (const [name, path] of [
		["Workspaces", "/admin/workspaces"],
		["Activity", "/admin/activity"],
		["Settings", "/admin/settings"],
	]) {
		await more.click();
		await page.getByRole("menuitem", { name }).click();
		await expect(page).toHaveURL(new RegExp(`${path}$`));
	}
});

test("on a phone, Share puts each role on its own line under the name, every control can be tapped, and nothing scrolls sideways", async ({ page, person, fake, db, browser }) => {
	const member = await newPerson(browser, db, fake, "phone share member");
	const name = `Phone share ${person.id.slice(0, 6)}`;
	const { id, slug } = await createWorkspace(page, name);
	await share(page, id, [{ userId: member.person.id, access: "edit" }]);
	await page.goto(`/?w=${slug}`);
	// On a phone Share is in the header's menu.
	await page.getByRole("button", { name: "Workspace actions" }).tap();
	await page.getByRole("menuitem", { name: "Share" }).tap();
	const dialog = page.getByRole("dialog", { name: `Share “${name}”` });
	const row = dialog.locator('[data-slot="workspace-member"]');
	const role = row.getByRole("button", { name: /^What / });
	await expect(role).toHaveText("Can edit");
	const email = row.getByText(member.person.email);
	expect((await role.boundingBox())!.y, "the role is under the name and email").toBeGreaterThan((await email.boundingBox())!.y);
	expect(await dialog.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
	// A tap 18px above the role button's middle, outside its 28px box, still reaches it (touch-target).
	const { x, y, width, height } = (await role.boundingBox())!;
	expect(height).toBeLessThan(44);
	await page.touchscreen.tap(x + width / 2, y + height / 2 - 18);
	await page.getByRole("menuitem", { name: /^Can ask/ }).tap();
	await expect(role).toHaveText("Can ask");
	await member.context.close();
});

test("on a phone, in dark mode, Share finds a team and adds it, its role can be tapped, and nothing scrolls sideways", async ({ page, admin }) => {
	const name = `Customer support and success ${admin.id.slice(0, 6)}`;
	const made = await page.request.post("/api/admin/teams", { data: { name, adminUserId: admin.id }, headers: { Origin: e2e.baseUrl } });
	expect(made.status(), await made.text()).toBe(201);
	const { team } = await jsonOf<{ team: { id: string } }>(made);
	const { slug } = await createWorkspace(page, `Phone teams ${admin.id.slice(0, 6)}`);

	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto(`/?w=${slug}`);
	await page.getByRole("button", { name: "Workspace actions" }).tap();
	await page.getByRole("menuitem", { name: "Share" }).tap();
	const dialog = page.getByRole("dialog", { name: /^Share “Phone teams/ });
	await dialog.getByRole("combobox", { name: "Add people or teams" }).fill(name);
	await page.getByRole("option", { name: new RegExp(`${name}.*1 member`) }).tap();
	const row = dialog.locator('[data-slot="workspace-team"]');
	const role = row.getByRole("button", { name: /^What / });
	await expect(role).toHaveText("Can ask");
	expect((await role.boundingBox())!.y, "the role is under the name").toBeGreaterThan((await row.getByText(name).boundingBox())!.y);
	expect(await dialog.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
	await role.tap();
	await page.getByRole("menuitem", { name: /^Can edit/ }).tap();
	await expect(role).toHaveText("Can edit");
	// Share saves in the background, after the role shows.
	await expect
		.poll(async () => (await jsonOf<{ workspace: { teams: { id: string; access: string }[] } }>(await page.request.get(`/api/workspaces/${slug}`))).workspace.teams)
		.toEqual([expect.objectContaining({ id: team.id, access: "edit" })]);
});
