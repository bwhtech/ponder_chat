import { randomBytes } from "node:crypto";
import { e2e } from "../env.ts";
import { expect, jsonOf, randomIp, signIn, test, uniqueEmail } from "../fixtures.ts";
import { createWorkspace, newPerson } from "../workspaces.ts";

const headers = { Origin: e2e.baseUrl };

test("an org admin assigns teams and shareable workspaces when inviting, sees pending access, and first sign-in joins them", async ({ page, admin, browser, db, fake }) => {
	const mark = randomBytes(3).toString("hex");
	const teamName = `Operations ${mark}`;
	const ownWorkspaceName = `Onboarding Guide ${mark}`;
	const otherWorkspaceName = `Private Notes ${mark}`;

	// Create an active team and a workspace the admin owns.
	const createdTeam = await page.request.post("/api/admin/teams", {
		data: { name: teamName, description: "Daily ops", adminUserId: admin.id },
		headers,
	});
	expect(createdTeam.ok()).toBe(true);
	const { team } = await jsonOf<{ team: { id: string } }>(createdTeam);
	const ownWorkspace = await createWorkspace(page, ownWorkspaceName);

	// Another user creates a private workspace: it must never appear in the admin's invite picker.
	const other = await newPerson(browser, db, fake, "private owner");
	await createWorkspace(other.page, otherWorkspaceName);
	await other.context.close();

	const invitee = uniqueEmail("priya nair");
	await page.goto("/admin/people");
	await page.getByRole("button", { name: "Invite people" }).click();
	const dialog = page.getByRole("dialog", { name: "Invite people" });

	await dialog.getByLabel("Emails").fill(invitee);
	const picker = dialog.getByRole("combobox", { name: "Add teams or workspaces" });
	await picker.click();
	await expect(page.getByRole("option", { name: new RegExp(teamName) })).toBeVisible();
	await expect(page.getByRole("option", { name: new RegExp(ownWorkspaceName) })).toBeVisible();
	await expect(page.getByRole("option", { name: new RegExp(otherWorkspaceName) })).toHaveCount(0);

	// Assign the team and switch role to Team admin.
	await page.getByRole("option", { name: new RegExp(teamName) }).click();
	const teamRow = dialog.locator('[data-slot="invite-team"]');
	await expect(teamRow).toContainText(teamName);
	await teamRow.getByRole("button", { name: new RegExp(`Role in ${teamName}`) }).click();
	await page.getByRole("menuitem", { name: /Team admin/ }).click();

	// Assign the workspace and switch access to Can edit.
	await picker.click();
	await page.getByRole("option", { name: new RegExp(ownWorkspaceName) }).click();
	const wsRow = dialog.locator('[data-slot="invite-workspace"]');
	await expect(wsRow).toContainText(ownWorkspaceName);
	await wsRow.getByRole("button", { name: new RegExp(`Access to ${ownWorkspaceName}`) }).click();
	await page.getByRole("menuitem", { name: /Can edit/ }).click();

	await dialog.getByRole("button", { name: "Invite", exact: true }).click();
	await expect(page.getByText(`Invited ${invitee}`)).toBeVisible();

	// Pending assignments show on the invited person's page before they sign in.
	await page.goto(`/admin/people/${encodeURIComponent(invitee)}`);
	await expect(page.getByRole("heading", { name: "Access on sign-in" })).toBeVisible();
	await expect(page.locator('[data-slot="pending-team"]')).toContainText(teamName);
	await expect(page.locator('[data-slot="pending-team"]')).toContainText("Team admin");
	await expect(page.locator('[data-slot="pending-workspace"]')).toContainText(ownWorkspaceName);
	await expect(page.locator('[data-slot="pending-workspace"]')).toContainText("Can edit");

	// First sign-in joins the invited team and workspace with the assigned roles.
	const joinedContext = await browser.newContext({ baseURL: e2e.baseUrl, extraHTTPHeaders: { "cf-connecting-ip": randomIp() } });
	const joinedPage = await joinedContext.newPage();
	await signIn(joinedPage, db, fake, invitee);
	const myTeams = await jsonOf<{ teams: { id: string; name: string; role: string }[] }>(await joinedPage.request.get("/api/teams/mine"));
	expect(myTeams.teams).toContainEqual(expect.objectContaining({ id: team.id, name: teamName, role: "admin" }));
	const myWorkspaces = await jsonOf<{ workspaces: { id: string; name: string; access: string }[] }>(await joinedPage.request.get("/api/workspaces"));
	expect(myWorkspaces.workspaces).toContainEqual(expect.objectContaining({ id: ownWorkspace.id, name: ownWorkspaceName, access: "edit" }));
	await joinedContext.close();

	// Cancelling a pending invite clears both team and workspace invites.
	const cancelled = uniqueEmail("rohan das");
	const postCancelled = await page.request.post("/api/admin/invites", {
		data: {
			emails: [cancelled],
			note: "",
			dailyCredits: null,
			sendEmail: false,
			teams: [{ id: team.id, role: "member" }],
			workspaces: [{ id: ownWorkspace.id, access: "ask" }],
		},
		headers,
	});
	expect(postCancelled.ok()).toBe(true);
	await page.goto(`/admin/people/${encodeURIComponent(cancelled)}`);
	await expect(page.locator('[data-slot="pending-workspace"]')).toContainText(ownWorkspaceName);
	const del = await page.request.delete(`/api/admin/invites/${encodeURIComponent(cancelled)}`, { headers });
	expect(del.ok()).toBe(true);
	expect(await db`select 1 from workspace_invites where email = ${cancelled}`).toHaveLength(0);
	expect(await db`select 1 from team_invites where email = ${cancelled}`).toHaveLength(0);
});
