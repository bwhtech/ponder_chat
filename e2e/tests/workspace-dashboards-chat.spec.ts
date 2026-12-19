import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { expect, jsonOf, test } from "../fixtures.ts";
import type { McpCall } from "../mcp/calls.ts";
import { addConnector, addDashboard, dashboardHref, dashboardPage, FRAPPE, signInToConnector } from "../dashboards.ts";
import { addChats, createWorkspace } from "../workspaces.ts";

/**
 * The chat beside a Dashboard (DashboardChatDrawer.vue): closed at first, the workspace's own
 * chat when open, and each message tells the model which Dashboard and which page of it the
 * person sees, without a word of it in the transcript. On a phone it covers the Dashboard.
 */
test.beforeEach(async ({ person }) => {
	void person;
});

const drawer = (page: Page) => page.locator('[data-slot="dashboard-chat-drawer"]');
const drawerMessages = (page: Page) => drawer(page).locator('[data-slot="message"]');

/** A workspace with the person signed in to its Frappe Connector, two Dashboards, and one chat from before. */
async function dashboards(page: Page, personId: string, db: Parameters<typeof addChats>[0]) {
	const workspace = await createWorkspace(page, "Sales room");
	const connector = await addConnector(page, workspace.id, "Insights", FRAPPE);
	await signInToConnector(page, workspace.id, connector.id);
	const sales = await addDashboard(page, workspace.id, { title: "Sales", description: "Revenue by region", sharedConnectorId: connector.id, path: "/insights/sales" });
	const ops = await addDashboard(page, workspace.id, { title: "Ops", sharedConnectorId: connector.id, path: "/insights/ops" });
	const [earlier] = await addChats(db, personId, workspace.id, 1);
	return { workspace, sales, ops, earlier };
}

async function send(page: Page, text: string) {
	const field = drawer(page).locator('[data-slot="prompt-input"] textarea');
	await field.fill(text);
	await field.press("Enter");
	await expect(drawerMessages(page).filter({ hasText: text }).first()).toBeVisible();
}

test("the chat beside a Dashboard knows its page, runs its Connector's tools, and opens previews inside it", async ({ page, person, db, fake }) => {
	const { workspace, sales, ops } = await dashboards(page, person.id, db);
	await page.goto(dashboardHref(workspace.slug, sales.slug));
	await dashboardPage.signedIn(page);

	await test.step("Closed at first; open, it says which Dashboard it sees", async () => {
		await expect(drawer(page)).toHaveCount(0);
		await expect(dashboardPage.chatToggle(page)).toHaveAttribute("aria-pressed", "false");
		await dashboardPage.chatToggle(page).click();
		await expect(dashboardPage.chatToggle(page)).toHaveAttribute("aria-pressed", "true");
		await expect(drawer(page).locator('[data-slot="dashboard-chat-context"]')).toHaveText("Viewing: Sales");
		await expect(dashboardPage.frameElement(page)).toBeVisible();
	});

	const order = `D${randomBytes(3).toString("hex")}`;
	await test.step("A message carries the page the frame shows, silently, and the Connector's tool runs with web search off", async () => {
		await dashboardPage.frame(page).getByRole("button", { name: "Q4 in APAC" }).press("Enter");
		await expect(dashboardPage.openInFrappe(page)).toHaveAttribute("href", /\/insights\/sales\/q4\?region=apac$/);
		await fake.chat({
			match: `order ${order}`,
			steps: [{ toolCalls: [{ name: "connector_call", input: { tool: "insights__find_order", input: { order } } }] }, { text: `Order ${order} is on its way.` }],
		});
		await send(page, `Where is order ${order}?`);
		await expect(drawerMessages(page).last()).toContainText(`Order ${order} is on its way.`);

		const [call] = await fake.calls(`order ${order}`);
		const sent = JSON.stringify(call.messages);
		expect(sent).toContain('<dashboard title=\\"Sales\\" connector=\\"Insights\\" connector_slug=\\"insights\\">');
		expect(sent).toContain("Current path: /insights/sales/q4?region=apac");
		expect(sent).toContain("Description: Revenue by region");
		expect(call.tools).toContain("connector_call");
		expect(call.tools).not.toContain("web_search");
		const ran = await jsonOf<McpCall[]>(await page.request.get(`${e2e.mcpUrl}/__mcp/calls?match=${order}`));
		expect(ran).toEqual([expect.objectContaining({ server: "oauth", tool: "find_order" })]);

		// Nothing of the note shows in the transcript, and the saved chat keeps only the person's words.
		await expect(drawerMessages(page).first()).toContainText(`Where is order ${order}?`);
		await expect(drawerMessages(page).filter({ hasText: /Current path|<dashboard|Configured path/ })).toHaveCount(0);
		const href = await drawer(page).locator('[data-slot="dashboard-chat-open-full"]').getAttribute("href");
		const saved = await page.request.get(`/api/threads/${href!.slice("/?t=".length)}`);
		expect(await saved.text()).not.toMatch(/Current path|<dashboard|Configured path/);
	});

	await test.step("An artifact opens inside the drawer, over the chat, with the Dashboard still in view", async () => {
		await fake.chat({
			match: `chart ${order}`,
			steps: [
				{ toolCalls: [{ name: "write_artifact", input: { id: "chart", kind: "html", title: `Chart ${order}`, content: "<p id=out>Q4 chart</p>" } }] },
				{ text: "I drew it." },
			],
		});
		await send(page, `Draw a chart ${order}`);
		await expect(drawerMessages(page).last()).toContainText("I drew it.");
		const preview = drawer(page).locator('[data-slot="dashboard-chat-preview"]');
		if (!(await preview.isVisible()))
			await drawer(page)
				.getByRole("button", { name: `Open Chart ${order}` })
				.click();
		await expect(preview.frameLocator(`iframe[title="Chart ${order}"]`).getByText("Q4 chart")).toBeVisible();
		await expect(dashboardPage.frameElement(page)).toBeVisible();
		await drawer(page).getByRole("button", { name: "Back to chat" }).click();
		await expect(preview).toHaveCount(0);
		await expect(drawerMessages(page).last()).toContainText("I drew it.");
	});

	await test.step("Another chat of the workspace opens from the switcher", async () => {
		await drawer(page).locator('[data-slot="dashboard-chat-switcher"]').click();
		await expect(page.getByRole("menuitem", { name: "New chat" })).toBeVisible();
		await page.getByRole("menuitem", { name: "Question 1" }).click();
		await expect(drawerMessages(page)).toHaveCount(1);
		await expect(drawerMessages(page).first()).toContainText("Question 1");
		await expect(drawer(page).locator('[data-slot="dashboard-chat-switcher"]')).toContainText("Question 1");
	});

	await test.step("Another Dashboard closes the chat, and starts a new one", async () => {
		await page.locator('[data-slot="workspace-tree-item"]', { hasText: "Sales room" }).locator('[data-slot="workspace-tree-dashboard"]', { hasText: "Ops" }).click();
		await expect(page).toHaveURL(new RegExp(`[?&]d=${ops.slug}`));
		await expect(drawer(page)).toHaveCount(0);
		await dashboardPage.chatToggle(page).click();
		await expect(drawer(page).locator('[data-slot="dashboard-chat-context"]')).toHaveText("Viewing: Ops");
		await expect(drawer(page).locator('[data-slot="dashboard-chat-switcher"]')).toContainText("New chat");
		await expect(drawerMessages(page)).toHaveCount(0);
	});

	await test.step("Open full chat takes the chat to its own page", async () => {
		await send(page, `Summarise Ops ${order}`);
		await expect(drawerMessages(page)).toHaveCount(2);
		const full = drawer(page).locator('[data-slot="dashboard-chat-open-full"]');
		const href = await full.getAttribute("href");
		expect(href).toMatch(/^\/\?t=/);
		await full.click();
		await expect(page).toHaveURL(new RegExp(`\\?t=${href!.slice(4)}$`));
		await expect(page.locator('[data-slot="dashboard-page"]')).toHaveCount(0);
		await expect(page.locator('[data-slot="message"]').first()).toContainText(`Summarise Ops ${order}`);
	});
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

	test("the chat covers the Dashboard, and Close or Escape goes back to it", async ({ page, person, db }) => {
		const { workspace, sales } = await dashboards(page, person.id, db);
		await page.goto(dashboardHref(workspace.slug, sales.slug));
		await dashboardPage.signedIn(page);
		await expect(page.getByRole("button", { name: "Chats" })).toBeVisible();

		await dashboardPage.chatToggle(page).click();
		const box = await drawer(page).boundingBox();
		expect(box).toEqual({ x: 0, y: 0, width: 390, height: 844 });
		await expect(drawer(page)).toBeFocused();
		await expect(page.locator('[data-slot="dashboard-page"] > [inert]')).toHaveCount(1);

		await drawer(page).getByRole("button", { name: "Close chat" }).click();
		await expect(drawer(page)).toHaveCount(0);
		await expect(dashboardPage.chatToggle(page)).toBeFocused();
		await expect(page.locator('[data-slot="dashboard-page"] > [inert]')).toHaveCount(0);

		await dashboardPage.chatToggle(page).click();
		await expect(drawer(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(drawer(page)).toHaveCount(0);
		await expect(dashboardPage.frame(page).locator("#session")).toHaveAttribute("data-state", "ok");
	});
});
