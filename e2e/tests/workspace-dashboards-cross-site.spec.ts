import { e2e } from "../env.ts";
import { expect, test } from "../fixtures.ts";
import { addConnector, addDashboard, dashboardHref, dashboardPage, FRAPPE, frappeRequests, signInToConnector } from "../dashboards.ts";
import { createWorkspace } from "../workspaces.ts";

/**
 * The embed host's session cookie is SameSite=None, so the browser sends it with a request that
 * any site starts, and the proxy signs each request with the person's token (docs/adr/0002). The
 * proxy refuses a request that the browser says another site started (server/embed/proxy.ts
 * fromEmbedHost), so another site can't act on the Frappe site as the person.
 *
 * Chromium refuses a public page's requests to this machine (Local Network Access), so a page on
 * the test's made-up site could not reach the embed host at all. With that check off, the browser
 * acts as between two sites on the internet. It is a launch option, so this file has its own browser.
 */
test.use({ launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] } });

test.beforeEach(async ({ person }) => {
	void person;
});

test("a request that another site sends to the embed host never reaches the Frappe site", async ({ page }) => {
	const workspace = await createWorkspace(page, "Cross-site");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const dashboard = await addDashboard(page, workspace.id, { title: "Sales", sharedConnectorId: connector.id, path: "/insights/sales" });
	await page.goto(dashboardHref(workspace.slug, dashboard.slug));
	await dashboardPage.signedIn(page);

	const since = Date.now();
	const marker = `from-elsewhere-${since}`;
	await page.context().route("http://elsewhere.example/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>Another site</p>" }));
	const elsewhere = await page.context().newPage();
	const refused: number[] = [];
	elsewhere.on("response", (response) => response.url().startsWith(e2e.embedUrl) && refused.push(response.status()));
	await elsewhere.goto("http://elsewhere.example/");
	await elsewhere.evaluate(
		async ({ embed, marker }) => {
			await fetch(`${embed}/api/method/demo.query?${marker}=fetch`, { method: "POST", mode: "no-cors", credentials: "include", body: "{}" });
			const sink = Object.assign(document.createElement("iframe"), { name: "sink" });
			const form = Object.assign(document.createElement("form"), { method: "POST", action: `${embed}/api/method/demo.query?${marker}=form`, target: "sink" });
			document.body.append(sink, form);
			const loaded = new Promise((done) => sink.addEventListener("load", done));
			form.submit();
			await loaded;
		},
		{ embed: e2e.embedUrl, marker },
	);
	await expect.poll(() => refused.length).toBe(2);
	expect(refused).toEqual([403, 403]);
	expect(await frappeRequests(page, e2e.mcpOAuthUrl, since, marker)).toEqual([]);
	await elsewhere.close();
	// The Dashboard's own frame still works.
	await page.getByRole("button", { name: "Reload dashboard" }).click();
	expect((await dashboardPage.query(page)).ok).toBe(true);
});
