import type { Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { e2e } from "../env.ts";
import { expect, jsonOf, signIn, test, uniqueEmail } from "../fixtures.ts";
import { newPerson } from "../workspaces.ts";

/**
 * Team admins (docs/teams-plan.md, ticket 2): the chat's Admin item opens /admin on Teams,
 * the shell has only Teams, and every other page and API answers no. On their team's page
 * they add people by email or invite new emails, and cancel invites. An invited email
 * joins the team at its first sign-in. The emails go to the fake (e2e/fake/server.ts).
 */
const headers = { Origin: e2e.baseUrl };
type Team = { team: { id: string; members: { email: string; role: string }[]; invites: { email: string }[] } };

const memberRow = (page: Page, email: string) => page.locator(`[data-member="${email}"]`);
const inviteRow = (page: Page, email: string) => page.locator(`[data-invite="${email}"]`);

test("a team admin opens /admin from the chat and sees only their teams", async ({ page, admin, browser, db, fake }) => {
	void admin;
	const name = `Hiring ${randomBytes(3).toString("hex")}`;
	const lead = await newPerson(browser, db, fake, "team admin lead");
	const made = await page.request.post("/api/admin/teams", { data: { name, adminUserId: lead.person.id }, headers });
	expect(made.status(), await made.text()).toBe(201);
	const added = await fake.email(lead.person.email);
	expect(added.subject).toBe(`You were added to ${name}`);
	expect(added.text).toContain(`You were added to ${name} as a team admin by`);

	// Unified Settings dialog: team admin opens Settings > Teams inline (no separate Admin menu item),
	// manages their team inside the dialog, and sees no org-admin sections.
	await lead.page.goto("/");
	await lead.page
		.getByRole("button", { name: /Ponder Chat/ })
		.first()
		.click();
	await expect(lead.page.getByRole("menuitem", { name: "Admin" })).toHaveCount(0);
	await lead.page.getByRole("menuitem", { name: "Settings" }).click();
	const settings = lead.page.getByRole("dialog", { name: "Settings" });
	await settings.getByRole("tab", { name: /Teams/ }).click();
	const teamCard = settings.locator(`[data-team="${name}"]`);
	await expect(teamCard).toBeVisible();
	for (const other of ["Overview", "Users", "Skills", "Activity"]) await expect(settings.getByRole("tab", { name: other, exact: true })).toHaveCount(0);
	await teamCard.getByRole("button", { name: "Manage" }).click();
	await expect(settings.getByRole("heading", { name, exact: true })).toBeVisible();

	// Direct /admin/teams redirect opens only their Teams panel, and org-admin paths fall back to Account.
	await lead.page.goto("/admin/teams");
	await expect(lead.page).toHaveURL(/\/\?settings=teams$/);
	await expect(lead.page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
	await expect(lead.page.locator(`[data-team="${name}"]`)).toBeVisible();
	await expect(lead.page.getByRole("button", { name: "New team" })).toHaveCount(0);
	for (const other of ["Overview", "Users", "Skills", "Activity"]) await expect(lead.page.getByRole("tab", { name: other, exact: true })).toHaveCount(0);

	// Org-only admin route falls back to Account and its API answers 403.
	await lead.page.goto("/admin/people");
	await expect(lead.page).toHaveURL(/\/\?settings=account$/);
	for (const other of ["Overview", "Users", "Skills", "Activity"]) await expect(lead.page.getByRole("tab", { name: other, exact: true })).toHaveCount(0);
	expect((await lead.page.request.get("/api/admin/people")).status()).toBe(403);

	// A person who admins no team sees no Admin item.
	const plain = await newPerson(browser, db, fake, "no team");
	await plain.page.goto("/");
	await plain.page
		.getByRole("button", { name: /Ponder Chat/ })
		.first()
		.click();
	await expect(plain.page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
	await expect(plain.page.getByRole("menuitem", { name: "Admin" })).toHaveCount(0);
	await Promise.all([lead.context.close(), plain.context.close()]);
});

test("a team admin adds people by email, invites a new email, and cancels the invite", async ({ page, admin, browser, db, fake }) => {
	void admin;
	const name = `Payroll ${randomBytes(3).toString("hex")}`;
	const [lead, colleague] = await Promise.all([newPerson(browser, db, fake, "payroll lead"), newPerson(browser, db, fake, "payroll colleague")]);
	const made = await page.request.post("/api/admin/teams", { data: { name, adminUserId: lead.person.id }, headers });
	const { team } = await jsonOf<Team>(made);

	await lead.page.goto(`/admin/teams/${team.id}`);

	// An email with an account: added at once via Add people, and told.
	await lead.page.getByRole("button", { name: "Add people" }).click();
	let dialog = lead.page.getByRole("dialog");
	await dialog.getByRole("combobox", { name: "Search by name or enter an email" }).fill(colleague.person.email.toUpperCase());
	await lead.page.getByRole("option", { name: new RegExp(colleague.person.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();
	await dialog.getByRole("button", { name: "Add", exact: true }).click();
	await expect(memberRow(lead.page, colleague.person.email)).toBeVisible();
	expect((await fake.email(colleague.person.email)).text).toContain(`You were added to ${name} as a member by`);

	// A new email: invited, as a team admin.
	const newcomer = uniqueEmail("payroll newcomer");
	await lead.page.getByRole("button", { name: "Add people" }).click();
	dialog = lead.page.getByRole("dialog");
	await dialog.getByRole("combobox", { name: "Search by name or enter an email" }).fill(newcomer);
	await lead.page.getByRole("option", { name: new RegExp(`Invite ${newcomer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).click();
	await dialog
		.locator(`[data-staged="${newcomer}"]`)
		.getByRole("button", { name: /Role for / })
		.click();
	await lead.page.getByRole("menuitem", { name: /Team admin/ }).click();
	await dialog.getByRole("button", { name: "Add", exact: true }).click();
	await expect(inviteRow(lead.page, newcomer)).toBeVisible();
	await expect(inviteRow(lead.page, newcomer).getByRole("button", { name: /Role for .*: Team admin/ })).toBeVisible();
	const invite = await fake.email(newcomer);
	expect(invite.subject).toBe("You are invited to Ponder Chat");
	expect(invite.text).toContain(`invited you to the team “${name}”`);
	const [allowed] = await db<{ team_only: boolean }[]>`select team_only from allowed_emails where email = ${newcomer}`;
	expect(allowed?.team_only).toBe(true);

	// Cancel it: the email may no longer sign in.
	await inviteRow(lead.page, newcomer)
		.getByRole("button", { name: `Actions for ${newcomer}` })
		.click();
	await lead.page.getByRole("menuitem", { name: "Cancel invite" }).click();
	await expect(inviteRow(lead.page, newcomer)).toHaveCount(0);
	expect(await db`select 1 from allowed_emails where email = ${newcomer}`).toHaveLength(0);

	// The activity log, for the org admin.
	await page.goto(`/admin/activity?person=${encodeURIComponent(newcomer)}`);
	await expect(page.getByText(`Invited them to “${name}” as a team admin`)).toBeVisible();
	await expect(page.getByText(`Cancelled their invite to “${name}”`)).toBeVisible();
	await Promise.all([lead.context.close(), colleague.context.close()]);
});

test("a team admin who makes themselves a member of their only team is asked first, then loses team management", async ({ page, admin, browser, db, fake }) => {
	void admin;
	const name = `Legal ${randomBytes(3).toString("hex")}`;
	const [lead, colleague] = await Promise.all([newPerson(browser, db, fake, "legal lead"), newPerson(browser, db, fake, "legal colleague")]);
	const { team } = await jsonOf<Team>(await page.request.post("/api/admin/teams", { data: { name, adminUserId: lead.person.id }, headers }));
	await page.request.put(`/api/admin/teams/${team.id}/members/${colleague.person.id}`, { data: { role: "admin" }, headers });

	await lead.page.goto(`/admin/teams/${team.id}`);
	await memberRow(lead.page, lead.person.email)
		.getByRole("button", { name: /Role for / })
		.click();
	await lead.page.getByRole("menuitem", { name: /Member/ }).click();
	await lead.page
		.getByRole("dialog", { name: new RegExp(`Make yourself a member of ${name}`) })
		.getByRole("button", { name: "Make member" })
		.click();
	await expect(lead.page.getByText("You are now a member")).toBeVisible();
	await expect(lead.page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
	await expect(lead.page.getByRole("button", { name: "Manage" })).toHaveCount(0);
	await lead.context.close();
});

test("an invited email joins the team at its first sign-in", async ({ page, admin, browser, db, fake }) => {
	void admin;
	const name = `Legal ${randomBytes(3).toString("hex")}`;
	const lead = await newPerson(browser, db, fake, "legal lead");
	const { team } = await jsonOf<Team>(await page.request.post("/api/admin/teams", { data: { name, adminUserId: lead.person.id }, headers }));
	const newcomer = uniqueEmail("legal newcomer");
	const invited = await lead.page.request.post(`/api/admin/teams/${team.id}/invites`, { data: { email: newcomer, role: "member" }, headers });
	expect(await jsonOf<{ invited?: boolean }>(invited)).toMatchObject({ invited: true });

	const context = await browser.newContext({ baseURL: e2e.baseUrl });
	await signIn(await context.newPage(), db, fake, newcomer);
	const after = await jsonOf<Team>(await lead.page.request.get(`/api/admin/teams/${team.id}`));
	expect(after.team.members.map((member) => [member.email, member.role])).toContainEqual([newcomer, "member"]);
	expect(after.team.invites).toEqual([]);

	// The activity log: they joined, nobody added them.
	const [account] = await db<{ id: string }[]>`select id from users where lower(email) = ${newcomer}`;
	await page.goto(`/admin/activity?person=${encodeURIComponent(account!.id)}`);
	await expect(page.getByText(`Joined “${name}” as a member, by invite`)).toBeVisible();
	await Promise.all([lead.context.close(), context.close()]);
});

test("on a phone, a team admin opens Teams in Settings and the team's page fits", async ({ page, admin, browser, db, fake }) => {
	void admin;
	const name = `Support ${randomBytes(3).toString("hex")}`;
	const lead = await newPerson(browser, db, fake, "phone team admin");
	const { team } = await jsonOf<Team>(await page.request.post("/api/admin/teams", { data: { name, adminUserId: lead.person.id }, headers }));

	await lead.page.setViewportSize({ width: 390, height: 844 });
	await lead.page.goto("/admin");
	await expect(lead.page).toHaveURL(/\/\?settings=teams$/);
	const settings = lead.page.getByRole("dialog", { name: "Settings" });
	await settings.locator(`[data-team="${name}"]`).getByRole("button", { name: "Manage" }).click();
	await expect(lead.page).toHaveURL(new RegExp(`\\/\\?settings=teams&team=${team.id}$`));
	await expect(settings.getByRole("button", { name: "Add people" })).toBeVisible();
	const width = await lead.page.evaluate(() => document.documentElement.scrollWidth);
	expect(width, "no sideways scroll").toBeLessThanOrEqual(390);
	await lead.context.close();
});
