import { randomBytes } from "node:crypto";
import { e2e } from "../env.ts";
import { expect, jsonOf, test } from "../fixtures.ts";
import { newPerson } from "../workspaces.ts";

const headers = { origin: e2e.baseUrl };

test("unified settings navigates admin RouterLinks, Breadcrumbs, Tools, dialogs, toasts, and unsaved guards", async ({ page, admin, browser, db, fake }) => {
	const mark = randomBytes(3).toString("hex");
	const lead = await newPerson(browser, db, fake, "unified lead");
	await db`update users set name = ${`Priya ${mark}`} where id = ${lead.person.id}`;

	const teamRes = await page.request.post("/api/admin/teams", {
		data: { name: `Field Ops ${mark}`, description: "Field coordinators", adminUserId: lead.person.id },
		headers,
	});
	expect(teamRes.status(), await teamRes.text()).toBe(201);

	const skillRes = await page.request.post("/api/admin/skills", {
		data: { name: `brief-${mark}`, description: "Write concise operational briefs." },
		headers,
	});
	expect(skillRes.ok(), await skillRes.text()).toBe(true);

	// 1. Desktop unified Settings: RouterLink navigation across Users -> Person, Teams -> Team, Skills -> SkillEdit, and Tools.
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/?settings=people");
	const settings = page.getByRole("dialog", { name: "Settings" });
	await expect(settings).toBeVisible();

	// Clicking a user row (<RouterLink>) opens Person detail, and Breadcrumbs navigates back.
	await settings.getByRole("link", { name: `Priya ${mark}` }).click();
	await expect(settings.getByRole("button", { name: "Set daily credits" })).toBeVisible();
	await settings.getByRole("link", { name: "Users", exact: true }).click();
	await expect(settings.getByRole("button", { name: "Invite people" })).toBeVisible();

	// Organization Teams -> Team detail -> Breadcrumbs back.
	await settings.getByRole("tab", { name: "Teams" }).nth(1).click();
	await settings.getByRole("link", { name: `Field Ops ${mark}` }).click();
	await expect(settings.getByRole("button", { name: "Add people" })).toBeVisible();
	await settings.getByRole("link", { name: "Teams", exact: true }).click();
	await expect(settings.getByRole("button", { name: "New team" })).toBeVisible();

	// Tools tab loads and shows built-in tools.
	await settings.getByRole("tab", { name: "Tools", exact: true }).click();
	await expect(settings.getByRole("heading", { name: "Tools", exact: true })).toBeVisible();
	await expect(settings.locator('[data-tool="web_search"]')).toBeVisible();

	// 2. Dirty-guard confirmation dialog (Email) mounts properly without deadlocking and lets the admin cancel or discard.
	await settings.getByRole("tab", { name: "Email", exact: true }).click();
	await expect(settings.getByRole("heading", { name: "Outgoing email" })).toBeVisible();
	await settings.getByLabel("Sender name").fill("Ops Sender");
	await expect(settings.getByText("Unsaved", { exact: true })).toBeVisible();

	await settings.getByRole("tab", { name: "Branding", exact: true }).click();
	const confirmDialog = page.getByRole("dialog", { name: /Discard unsaved changes/i });
	await expect(confirmDialog).toBeVisible();
	await confirmDialog.getByRole("button", { name: "Cancel" }).click();
	await expect(settings.getByRole("heading", { name: "Outgoing email" })).toBeVisible();

	await settings.getByRole("tab", { name: "Branding", exact: true }).click();
	await expect(confirmDialog).toBeVisible();
	await confirmDialog.getByRole("button", { name: "Discard" }).click();
	await expect(settings.getByRole("heading", { name: "Branding", exact: true })).toBeVisible();

	// 3. SkillEdit dirty-guard triggers on sidebar tab switch too.
	await settings.getByRole("tab", { name: "Skills", exact: true }).click();
	await settings.getByRole("link", { name: new RegExp(`Brief ${mark}`, "i") }).click();
	await expect(settings.getByLabel("Description")).toBeVisible();
	await settings.getByLabel("Description").fill("Changed unsaved description");
	await settings.getByRole("tab", { name: "Overview", exact: true }).click();
	await expect(confirmDialog).toBeVisible();
	await confirmDialog.getByRole("button", { name: "Discard" }).click();
	await expect(settings.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();

	// 4. General dirty-guard triggers on sidebar tab switch.
	await settings.getByRole("tab", { name: "General", exact: true }).click();
	const defaultCredits = settings.getByLabel("Default daily credits");
	await expect(defaultCredits).toBeVisible();
	await defaultCredits.fill("420");
	await settings.getByRole("tab", { name: "Overview", exact: true }).click();
	await expect(confirmDialog).toBeVisible();
	await confirmDialog.getByRole("button", { name: "Discard" }).click();
	await expect(settings.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();

	// 5. Phone (390x844) renders Users rows (no ListRow :route crash), has non-overlapping mobile bar, and switches via All settings.
	await page.setViewportSize({ width: 390, height: 844 });
	await settings.locator('[data-slot="settings-mobile-nav-toggle"]').click();
	await settings.getByRole("tab", { name: /^Users/ }).click();
	await expect(settings.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
	await expect(settings.getByText(`Priya ${mark}`)).toBeVisible();
	// Tapping mobile ListRow navigates to Person detail.
	await settings.getByText(`Priya ${mark}`).click();
	await expect(settings.getByText(lead.person.email)).toBeVisible();

	// Ensure close button in mobile top bar does not overlap search input when mobile nav is open.
	await settings.locator('[data-slot="settings-mobile-nav-toggle"]').click();
	const searchBox = await settings.locator('[data-slot="settings-search"]').boundingBox();
	const closeBox = await settings.locator('[data-slot="settings-close-mobile"]').boundingBox();
	expect(searchBox).not.toBeNull();
	expect(closeBox).not.toBeNull();
	if (searchBox === null || closeBox === null) throw new Error("Expected mobile search and close controls to have bounding boxes");
	expect(searchBox.y).toBeGreaterThanOrEqual(closeBox.y + closeBox.height);

	// 6. Narrow desktop (700x800) uses mobile layout consistently with no nested AccountMenu inside the dialog.
	await page.setViewportSize({ width: 700, height: 800 });
	await settings.getByRole("tab", { name: "Overview", exact: true }).click();
	await expect(settings.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
	const visibleNestedAccountMenus = await settings
		.locator('[data-slot="admin-dialog-panel"] [aria-label^="Account menu"]')
		.evaluateAll((nodes) => nodes.filter((el) => el.getBoundingClientRect().width > 0).length);
	expect(visibleNestedAccountMenus).toBe(0);

	// 7. Team admin self-demotion inside unified Settings returns cleanly to Teams panel and refreshes scope.
	const { team } = await jsonOf<{ team: { id: string } }>(teamRes);
	const addSecondAdmin = await page.request.put(`/api/admin/teams/${team.id}/members/${admin.id}`, { data: { role: "admin" }, headers });
	expect(addSecondAdmin.ok(), await addSecondAdmin.text()).toBe(true);
	await lead.page.goto("/");
	await lead.page
		.getByRole("button", { name: /Ponder Chat/ })
		.first()
		.click();
	await lead.page.getByRole("menuitem", { name: "Settings" }).click();
	const leadSettings = lead.page.getByRole("dialog", { name: "Settings" });
	await leadSettings.getByRole("tab", { name: /Teams/ }).click();
	await leadSettings.getByRole("button", { name: "Manage" }).click();
	await expect(leadSettings.getByRole("heading", { name: `Field Ops ${mark}`, exact: true })).toBeVisible();
	await leadSettings.getByRole("button", { name: `Role for Priya ${mark}: Team admin` }).click();
	await lead.page.getByRole("menuitem", { name: /^Member/ }).click();
	const demoteConfirm = lead.page.getByRole("dialog", { name: new RegExp(`Make yourself a member of Field Ops ${mark}`) });
	await expect(demoteConfirm).toBeVisible();
	await demoteConfirm.getByRole("button", { name: "Make member" }).click();
	await expect(leadSettings.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
	await expect(leadSettings.getByRole("button", { name: "Manage" })).toHaveCount(0);
	expect(team.id).toBeTruthy();

	await lead.context.close();
});
