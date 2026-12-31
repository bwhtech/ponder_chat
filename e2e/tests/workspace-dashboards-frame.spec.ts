import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { expect, test } from "../fixtures.ts";
import { addConnector, addDashboard, dashboardHref, dashboardPage, FRAPPE, frappeRequests, SECOND_FRAPPE, signInToConnector } from "../dashboards.ts";
import { createWorkspace } from "../workspaces.ts";

/**
 * A Dashboard's frame in a real browser (docs/adr/0002): the Frappe page loads from the embed
 * host, signed with the person's own token, and nothing of Ponder's reaches it or the site.
 * The fake Frappe site is e2e/mcp/frappe.ts.
 */
test.beforeEach(async ({ person }) => {
	void person;
});

test("the frame shows the Frappe page as the person, and can reach nothing of Ponder's", async ({ page, playwright }) => {
	const since = Date.now();
	const workspace = await createWorkspace(page, "Sales desk");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: connector.id, path: "/insights/sales" });

	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	await expect(dashboardPage.frameElement(page)).toHaveAttribute("src", new RegExp(`^${e2e.embedUrl}/_ponder/launch\\?token=`));
	// The frame can't navigate the Ponder tab: no allow-top-navigation in its sandbox.
	const sandbox = await dashboardPage.frameElement(page).getAttribute("sandbox");
	expect(sandbox).toBeTruthy();
	const flags = sandbox!.split(/\s+/);
	expect(flags).toContain("allow-scripts");
	expect(flags).toContain("allow-same-origin");
	expect(flags).not.toContain("allow-top-navigation");
	expect(flags).not.toContain("allow-top-navigation-by-user-activation");
	const user = await dashboardPage.signedIn(page);
	expect(user).toMatch(/^user\d+@frappe\.test$/);

	await test.step("Frappe's own page works: user_id is set, no sid, and X-Frappe-Site-Name never reaches the site", async () => {
		const query = await dashboardPage.query(page);
		expect(query).toEqual({ ok: true, user, site: new URL(e2e.mcpOAuthUrl).host, path: "/insights/sales" });
		const reached = await frappeRequests(page, e2e.mcpOAuthUrl, since, "/api/method/demo.query");
		// Every page call through the proxy, this person's and other tests', reached the site with none of the browser's headers.
		expect(reached.filter((request) => request.user === user).length).toBeGreaterThan(0);
		for (const request of reached) expect(request).toMatchObject({ cookie: null, siteName: null, origin: null });
	});

	await test.step("Inside the frame, Ponder's cookies and pages are out of reach", async () => {
		const frame = page.frames().find((each) => each.url().startsWith(e2e.embedUrl));
		expect(frame, "the Dashboard's frame").toBeTruthy();
		const seen = await frame!.evaluate(async (ponder) => {
			let parentCookie: string;
			try {
				parentCookie = `read: ${window.parent.document.cookie}`;
			} catch (error) {
				parentCookie = (error as Error).name;
			}
			let api: string;
			try {
				const response = await fetch(`${ponder}/api/me`, { credentials: "include" });
				api = `answered ${response.status}`;
			} catch (error) {
				api = (error as Error).name;
			}
			return { cookie: document.cookie, parentCookie, api, origin: location.origin };
		}, e2e.baseUrl);
		expect(seen.origin).toBe(e2e.embedUrl);
		expect(seen.parentCookie).toBe("SecurityError");
		expect(seen.api).toBe("TypeError");
		expect(seen.cookie).toContain("user_id=");
		expect(seen.cookie).not.toMatch(/(^|;\s*)(sid|ponder_embed|better-auth\.[\w.]+)=/);
	});

	await test.step("A link to another site opens in a new tab, never in the frame", async () => {
		await page.context().route("https://example.invalid/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>Elsewhere</p>" }));
		const popup = page.context().waitForEvent("page");
		await dashboardPage.frame(page).locator("#external").press("Enter");
		const opened = await popup;
		await opened.waitForURL("https://example.invalid/external");
		await opened.close();
		await expect(dashboardPage.frame(page).locator("#title")).toHaveText("insights / sales");
	});

	await test.step("The embed host gives nothing without a launch, and a launch only once", async () => {
		// A client with none of the browser's cookies.
		const stranger = await playwright.request.newContext();
		const bare = await stranger.get(`${e2e.embedUrl}/insights/sales`, { maxRedirects: 0 });
		expect(bare.status()).toBe(401);
		const src = await dashboardPage.frameElement(page).getAttribute("src");
		const replay = await stranger.get(src!, { maxRedirects: 0 });
		expect(replay.status()).toBe(401);
		expect(replay.headers()["set-cookie"]).toBeUndefined();
		await stranger.dispose();
	});
});

test("a page the site doesn't have shows the site's own not-found page", async ({ page }) => {
	const workspace = await createWorkspace(page, "Sales desk");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "To-dos", sharedConnectorId: connector.id, path: "/todo" });

	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	await expect(dashboardPage.frame(page).locator("body")).toHaveText("Cannot GET /todo");
});

test("Dashboards of one Frappe site share the browser; another site's pauses the older tabs until they reload", async ({ page }) => {
	const workspace = await createWorkspace(page, "Two sites");
	const first = await addConnector(page, workspace.id, "Insights", FRAPPE);
	const second = await addConnector(page, workspace.id, "Branch Insights", SECOND_FRAPPE);
	await signInToConnector(page, workspace.id, first.id);
	await signInToConnector(page, workspace.id, second.id);
	const sales = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: first.id, path: "/insights/sales" });
	const users = await addDashboard(page, workspace.id, { title: "Users", sharedConnectorId: first.id, path: "/desk/users" });
	const branch = await addDashboard(page, workspace.id, { title: "Branch sales", sharedConnectorId: second.id, path: "/insights/sales" });
	const paused = (tab: Page) => tab.locator('[data-slot="dashboard-paused"]');

	await page.goto(dashboardHref(workspace.slug, sales.slug));
	await dashboardPage.signedIn(page);
	const sameSite = await page.context().newPage();
	await sameSite.goto(dashboardHref(workspace.slug, users.slug));
	await dashboardPage.signedIn(sameSite);

	await test.step("Two Dashboards of the same site both keep working", async () => {
		await expect(dashboardPage.body(page)).toHaveAttribute("data-phase", "frame");
		const frame = page.frames().find((each) => each.url().startsWith(e2e.embedUrl))!;
		const answer = await frame.evaluate(async () => (await fetch("/api/method/frappe.auth.get_logged_user")).status);
		expect(answer).toBe(200);
	});

	const otherSite = await page.context().newPage();
	await otherSite.goto(dashboardHref(workspace.slug, branch.slug));
	expect(await dashboardPage.signedIn(otherSite)).toMatch(/@second\.frappe\.test$/);

	await test.step("Another site's Dashboard pauses the older tabs", async () => {
		await expect(paused(page)).toBeVisible();
		await expect(paused(sameSite)).toBeVisible();
		await expect(dashboardPage.frameElement(page)).toHaveCount(0);
		await expect(dashboardPage.body(otherSite)).toHaveAttribute("data-phase", "frame");
	});

	await test.step("Reload brings the older tab back, and pauses the other site's", async () => {
		await page.getByRole("button", { name: "Reload this dashboard" }).click();
		expect(await dashboardPage.signedIn(page)).toMatch(/@frappe\.test$/);
		await expect(paused(otherSite)).toBeVisible();
	});
	await sameSite.close();
	await otherSite.close();
});

test("signing out of Ponder ends the Dashboard's session at once, even for the address bar", async ({ page }) => {
	const workspace = await createWorkspace(page, "Sign-out desk");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: connector.id, path: "/insights/sales" });
	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	const user = await dashboardPage.signedIn(page);

	// The embed host's address typed in a tab of its own: the browser sends Sec-Fetch-Site "none", with the session cookie.
	const tab = await page.context().newPage();
	const before = await tab.goto(`${e2e.embedUrl}/insights/sales`);
	expect(before?.status()).toBe(200);

	const signedOut = await page.request.post("/api/auth/sign-out", { data: {}, headers: { origin: e2e.baseUrl } });
	expect(signedOut.ok(), await signedOut.text()).toBe(true);
	// Ponder can't clear the embed host's cookie: it is still there, and opens nothing.
	expect((await page.context().cookies(e2e.embedUrl)).map((cookie) => cookie.name)).toContain("ponder_embed");
	const since = Date.now();
	const after = await tab.goto(`${e2e.embedUrl}/insights/sales`);
	expect(after?.status()).toBe(401);
	await expect(tab.getByText("Open this Dashboard again from Ponder.")).toBeVisible();
	const call = await tab.evaluate(async () => (await fetch("/api/method/frappe.auth.get_logged_user")).status);
	expect(call).toBe(401);
	// Other tests' people use the same fake site at the same time: none of this person's requests reached it.
	expect((await frappeRequests(page, e2e.mcpOAuthUrl, since)).filter((request) => request.user === user)).toEqual([]);
	await tab.close();
});

test("a launch for another Frappe site clears what the last one left on the embed origin, and keeps the cookies", async ({ page }) => {
	const workspace = await createWorkspace(page, "Storage desk");
	const first = await addConnector(page, workspace.id, "Insights", FRAPPE);
	const second = await addConnector(page, workspace.id, "Branch Insights", SECOND_FRAPPE);
	await signInToConnector(page, workspace.id, first.id);
	await signInToConnector(page, workspace.id, second.id);
	const sales = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: first.id, path: "/insights/sales" });
	const users = await addDashboard(page, workspace.id, { title: "Users", sharedConnectorId: first.id, path: "/desk/users" });
	const branch = await addDashboard(page, workspace.id, { title: "Branch sales", sharedConnectorId: second.id, path: "/insights/sales" });
	const embedFrame = () => page.frames().find((each) => each.url().startsWith(e2e.embedUrl))!;
	const siteAsset = () => embedFrame().evaluate(async () => (await fetch("/assets/site.txt")).text());
	const launched = () => page.waitForResponse((response) => response.url().startsWith(`${e2e.embedUrl}/_ponder/launch`));

	await test.step("The first launch, with no session yet, clears the origin's storage", async () => {
		const launch = launched();
		await page.goto(dashboardHref(workspace.slug, sales.slug));
		expect((await (await launch).allHeaders())["clear-site-data"]).toBe('"cache", "storage"');
		await dashboardPage.signedIn(page);
		await embedFrame().evaluate(() => localStorage.setItem("left-by", "the first site"));
		expect(await siteAsset()).toBe(new URL(e2e.mcpOAuthUrl).host);
	});

	await test.step("A launch of the same site keeps it", async () => {
		const launch = launched();
		await page.goto(dashboardHref(workspace.slug, users.slug));
		expect((await (await launch).allHeaders())["clear-site-data"]).toBeUndefined();
		await dashboardPage.signedIn(page);
		expect(await embedFrame().evaluate(() => localStorage.getItem("left-by"))).toBe("the first site");
	});

	await test.step("A launch of another site clears it, and its cookies and page still work", async () => {
		const launch = launched();
		await page.goto(dashboardHref(workspace.slug, branch.slug));
		expect((await (await launch).allHeaders())["clear-site-data"]).toBe('"cache", "storage"');
		expect(await dashboardPage.signedIn(page)).toMatch(/@second\.frappe\.test$/);
		expect(await siteAsset()).toBe(new URL(e2e.mcpOAuth2Url).host);
		// The page's own call through the proxy needs ponder_embed, which the same answer set.
		expect((await dashboardPage.query(page)).ok).toBe(true);
		const seen = await embedFrame().evaluate(() => ({ stored: localStorage.getItem("left-by"), cookie: document.cookie }));
		expect(seen.stored).toBeNull();
		expect(seen.cookie).toMatch(/(^|;\s*)user_id=[^;]*%40second\.frappe\.test/);
		expect(seen.cookie).toMatch(/(^|;\s*)system_user=/);
		expect((await page.context().cookies(e2e.embedUrl)).map((cookie) => cookie.name).sort()).toEqual(["ponder_embed", "system_user", "user_id"]);
	});
});

test("the sidebar folds a workspace's Dashboards, and the header follows the frame's page", async ({ page }) => {
	const workspace = await createWorkspace(page, "Folding desk of the regional sales operations team");
	const empty = await createWorkspace(page, "No dashboards yet");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: connector.id, path: "/insights/sales" });
	const row = (name: string) => page.locator('[data-slot="workspace-tree-item"]', { hasText: name });
	const toggle = row("Folding desk").locator('[data-slot="workspace-tree-toggle"]');

	await page.goto(`/?w=${empty.slug}`);
	await test.step("A workspace with Dashboards shows them; one without has no chevron", async () => {
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await expect(row("Folding desk").locator('[data-slot="workspace-tree-dashboard"]')).toHaveText(["Sales"]);
		await expect(row("No dashboards yet").locator('[data-slot="workspace-tree-toggle"]')).toHaveCount(0);
		// A long name ends before the chevron, which always shows, and never runs under it.
		const name = await row("Folding desk").locator('[data-slot="row-title"] .truncate').first().boundingBox();
		const chevron = await toggle.boundingBox();
		expect(name!.x + name!.width).toBeLessThanOrEqual(chevron!.x);
		const plus = await page.getByRole("button", { name: "New workspace", exact: true }).locator(".lucide-plus").boundingBox();
		expect(chevron!.x + chevron!.width / 2).toBeCloseTo(plus!.x + plus!.width / 2, 0);
	});

	await test.step("A fold stays after a reload", async () => {
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(row("Folding desk").locator('[data-slot="workspace-tree"]')).not.toBeVisible();
		expect(await page.evaluate(() => localStorage.getItem("ponder-chat:folded-workspaces"))).toContain(workspace.id);
		await page.reload();
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await toggle.click();
		await expect(row("Folding desk").locator('[data-slot="workspace-tree-dashboard"]')).toBeVisible();
		expect(await page.evaluate(() => localStorage.getItem("ponder-chat:folded-workspaces"))).toBeNull();
	});

	await test.step("The header names the workspace and follows the frame; Reload goes back to the Dashboard's page", async () => {
		await row("Folding desk").locator('[data-slot="workspace-tree-dashboard"]').click();
		await expect(page).toHaveURL(new RegExp(`[?&]d=${dashboard.slug}`));
		await expect(page.locator('[data-slot="dashboard-breadcrumb"]')).toHaveText(/Folding desk of the regional sales operations team\s*\/\s*Sales/);
		await dashboardPage.signedIn(page);
		await expect(dashboardPage.openInFrappe(page)).toHaveAttribute("href", `${e2e.mcpOAuthUrl}/insights/sales`);
		await dashboardPage.frame(page).getByRole("button", { name: "Q4 in APAC" }).press("Enter");
		await expect(dashboardPage.openInFrappe(page)).toHaveAttribute("href", `${e2e.mcpOAuthUrl}/insights/sales/q4?region=apac`);
		await page.getByRole("button", { name: "Reload dashboard" }).click();
		await expect(dashboardPage.frame(page).locator("#route")).toHaveText("/insights/sales");
		await expect(dashboardPage.openInFrappe(page)).toHaveAttribute("href", `${e2e.mcpOAuthUrl}/insights/sales`);
		await page.locator('[data-slot="dashboard-breadcrumb"]').getByRole("link", { name: "Folding desk" }).click();
		await expect(page).toHaveURL(new RegExp(`[?&]w=${workspace.slug}$`));
	});
});
