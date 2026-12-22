import type { Page } from "@playwright/test";
import { expect, chat, firstSignIn, jsonOf, test, uniqueEmail } from "../fixtures.ts";
import { createWorkspace, newPerson, share } from "../workspaces.ts";

const saved = "/api/me/onboarding";

function withBoot(page: Page, fields: Record<string, unknown>) {
	return page.route("/", async (route) => {
		const response = await route.fetch();
		const html = await response.text();
		const body = html.replace(/(id="ponder-boot">)([^<]+)/, (_, prefix: string, data: string) => {
			const boot: unknown = JSON.parse(data);
			if (!boot || typeof boot !== "object") throw new Error("Missing boot data");
			return prefix + JSON.stringify({ ...boot, ...fields }).replace(/</g, "\\u003c");
		});
		await route.fulfill({ response, body });
	});
}

test("with no workspaces a branded welcome puts a draft in the composer without sending it", async ({ page, db, fake }) => {
	await firstSignIn(page, db, fake, uniqueEmail("new chat"));
	// Other tests can open workspaces to the whole organisation. Keep this browser's list empty.
	await withBoot(page, { workspaces: [], appName: "Willow" });
	await page.goto("/");
	const welcome = page.getByRole("dialog", { name: "Welcome to Willow" });
	const save = page.waitForResponse(saved);
	await welcome.getByRole("button", { name: "Draft a follow-up email" }).click();
	await expect(chat.field(page)).toBeFocused();
	await expect(chat.field(page)).toHaveValue(/follow-up email/);
	await expect(chat.messages(page)).toHaveCount(0);
	expect((await save).ok()).toBe(true);
	await page.reload();
	await expect(chat.field(page)).toBeVisible();
	await expect(welcome).toHaveCount(0);
	expect(await jsonOf(await page.request.get("/api/me"))).not.toHaveProperty("welcome");
});

test("Settings and connector returns take priority over a first-login welcome", async ({ page, db, fake }) => {
	await firstSignIn(page, db, fake, uniqueEmail("settings link"));
	const settings = page.getByRole("dialog", { name: "Settings" });
	const welcome = page.getByRole("dialog", { name: /Welcome to/ });
	for (const tab of ["usage", "connectors"]) {
		await page.goto("/?settings=" + tab);
		await expect(settings.getByRole("tab", { name: new RegExp(tab, "i") })).toHaveAttribute("aria-selected", "true");
		await settings.getByRole("button", { name: "Close settings" }).click();
		await expect(settings).toBeHidden();
		await expect(welcome).toHaveCount(0);
	}
	await page.goto("/");
	await expect(welcome).toBeVisible();
});

test("a workspace link goes straight through and the next blank chat offers the shared workspace", async ({ page, db, fake, browser }) => {
	const person = await firstSignIn(page, db, fake, uniqueEmail("editor"));
	const owner = await newPerson(browser, db, fake, "owner");
	try {
		const space = await createWorkspace(owner.page, "Field notes");
		await share(owner.page, space.id, [{ userId: person.id, access: "edit" }]);
		await page.goto("/?w=" + space.slug);
		await expect(page.getByText("Field notes", { exact: true }).first()).toBeVisible();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await page.goto("/");
		const welcome = page.getByRole("dialog");
		await expect(welcome.getByRole("button", { name: "Chat without a workspace" })).toBeVisible();
		const save = page.waitForResponse(saved);
		await welcome.getByRole("button", { name: /Field notes.*Can edit/ }).click();
		await expect(page).toHaveURL("/?w=" + space.slug);
		await expect(welcome).toHaveCount(0);
		expect((await save).ok()).toBe(true);
	} finally {
		await owner.context.close();
	}
});

test("dismissing the welcome leaves later team and organisation promotions independent", async ({ page, db, fake }) => {
	const person = await firstSignIn(page, db, fake, uniqueEmail("promoted"));
	await page.goto("/");
	await expect(page.getByRole("dialog")).toBeVisible();
	const save = page.waitForResponse(saved);
	await page.keyboard.press("Escape");
	expect((await save).ok()).toBe(true);
	await expect(chat.field(page)).toBeFocused();
	expect((await page.request.put(saved, { data: { area: "org" } })).status()).toBe(403);
	const team = crypto.randomUUID();
	await db`insert into teams (id, name, created_by) values (${team}, ${team}, ${person.id})`;
	await db`insert into team_members (team_id, user_id, role, added_by) values (${team}, ${person.id}, 'admin', ${person.id})`;
	await page.goto("/admin/");
	const guide = page.getByRole("complementary", { name: "Getting started" });
	await expect(guide.getByText("You’re a team admin")).toBeVisible();
	await expect(guide.getByRole("button", { name: "Configure your system" })).toHaveCount(0);
	await guide.getByText("View team members").click();
	await expect(page).toHaveURL("/admin/teams/" + team);
	await expect(guide.getByText("2 of 2")).toBeVisible();
	const complete = page.waitForResponse(saved);
	await guide.getByRole("button", { name: "Done" }).click();
	expect((await complete).ok()).toBe(true);
	await expect(guide).toHaveCount(0);
	expect(await jsonOf(await page.request.get("/api/me"))).not.toHaveProperty("guide");

	await db`update users set role='admin' where id = ${person.id}`;
	await page.route("/api/brand", (route) => route.fulfill({ json: { appName: "Willow" } }));
	await page.goto("/admin/");
	await expect(guide.getByText("Welcome to Willow Admin")).toBeVisible();
	const toggle = guide.getByRole("button", { name: /Getting started/ });
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await toggle.click();
	const configure = guide.getByRole("button", { name: /Configure your system/ });
	await configure.click();
	const settings = page.getByRole("dialog", { name: "Settings" });
	await expect(settings.getByLabel("Default daily credits")).toBeVisible();
	await expect(page).toHaveURL("/admin/");
	await settings.getByRole("button", { name: "Close settings" }).click();
	await expect(settings).toBeHidden();
	await expect(guide.getByText("2 of 3")).toBeVisible();
	const dismiss = page.waitForResponse(saved);
	await guide.getByText("Dismiss guide").click();
	expect((await dismiss).ok()).toBe(true);
	await expect(guide).toHaveCount(0);
	expect(await jsonOf(await page.request.get("/api/me"))).not.toHaveProperty("guide");
});

test("on phones an organisation admin can explore Settings from the guide and return to it", async ({ page, db, fake }) => {
	const person = await firstSignIn(page, db, fake, uniqueEmail("phone admin"));
	await db`update users set role = 'admin' where id = ${person.id}`;
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/admin/");
	const guide = page.getByRole("complementary", { name: "Getting started" });
	await guide.getByRole("button", { name: "Configure your system" }).click();
	await expect(page).toHaveURL("/admin/settings");
	await expect(page.getByLabel("Default daily credits")).toBeVisible();
	await expect(guide.getByRole("button", { name: /Getting started/ })).toHaveAttribute("aria-expanded", "false");
	await page.goBack();
	await expect(page).toHaveURL("/admin/");
	await expect(guide.getByText("2 of 3")).toBeVisible();
});

test("an organisation workspace offers ordinary chat too, with credit notices taking priority", async ({ page, db, fake }) => {
	const person = await firstSignIn(page, db, fake, uniqueEmail("no credits"));
	await db`insert into credit_limits (user_id, daily_credits) values (${person.id}, 0)`;
	await page.goto("/");
	await expect(page.locator('[data-slot="out-of-credits"]')).toBeVisible();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await db`delete from credit_limits where user_id = ${person.id}`;
	// Give just this browser an organisation-wide workspace, without sharing it with concurrent tests.
	const space = await createWorkspace(page, "Staff handbook");
	await withBoot(page, { workspaces: [{ ...space, name: "Staff handbook", access: "ask", orgAccess: "ask", memberCount: 0, teamCount: 0 }] });
	await page.setViewportSize({ width: 375, height: 667 });
	await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
	await page.goto("/");
	const welcome = page.getByRole("dialog");
	await expect(welcome.getByRole("button", { name: /Staff handbook.*Everyone.*Can ask/ })).toBeVisible();
	await welcome.getByRole("button", { name: "Chat without a workspace" }).click();
	await expect(chat.field(page)).toBeFocused();
	await expect(chat.field(page)).toHaveValue("");
	await expect(page).toHaveURL("/");
});
