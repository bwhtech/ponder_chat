import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { e2e } from "../env.ts";
import { chat, expect, jsonOf, test } from "../fixtures.ts";
import type { McpCall } from "../mcp/calls.ts";
import { SHOP_KEY } from "../mcp/server.ts";
import { createWorkspace, newPerson, share, workspacePage } from "../workspaces.ts";

/**
 * Workspace-level MCP connectors end-to-end against the test MCP servers (e2e/mcp/server.ts):
 * a workspace editor adds connectors, members see them with an Authenticate button to connect
 * their own accounts (OAuth and personal API key), and authenticated members use those tools
 * inside that workspace's chats only.
 */
const OAUTH = `${e2e.mcpOAuthUrl}/mcp`;
const KEY = `${e2e.mcpUrl}/key/mcp`;
const OPEN = `${e2e.mcpUrl}/open/mcp`;

const orderNumber = () => `W${randomBytes(3).toString("hex")}`;
const call = (tool: string, input: Record<string, unknown>) => ({ name: "connector_call", input: { tool, input } });

async function serverCalls(page: Page, order: string): Promise<McpCall[]> {
	return jsonOf(await page.request.get(`${e2e.mcpUrl}/__mcp/calls?match=${order}`));
}

const setupSection = (page: Page) => page.locator('[data-slot="workspace-setup"]');
const connectorsSection = (page: Page) => page.locator('[data-slot="workspace-connectors"]');

test.beforeEach(async ({ person }) => {
	void person;
});

test("editor adds OAuth and API-key connectors; member authenticates their own accounts and uses tools in workspace chat", async ({ page, browser, db, fake }) => {
	const member = await newPerson(browser, db, fake, "ws-conn-member");
	try {
		const workspace = await createWorkspace(page, "Store Ops", "Help with store orders.");
		await share(page, workspace.id, [{ userId: member.person.id, access: "ask" }]);

		// 1. Owner adds an OAuth connector from the Connectors setup card, then an API-key connector from the Connectors section.
		await page.goto(`/?w=${workspace.slug}`);
		await expect(setupSection(page).locator('[data-step="connectors"]')).toBeVisible();
		await expect(connectorsSection(page)).toHaveCount(0);

		await test.step("Owner adds an OAuth workspace connector from the setup card", async () => {
			await setupSection(page).getByRole("button", { name: "Add connector" }).click();
			const dialog = page.getByRole("dialog");
			await dialog.getByLabel("Server URL").fill(OAUTH);
			await expect(dialog.getByText(/Uses sign-in\./)).toBeVisible();
			await dialog.getByLabel("Name").fill("Shop OAuth");
			await dialog.getByRole("button", { name: "Add connector", exact: true }).click();
			await expect(dialog.getByText("Shop OAuth added")).toBeVisible();
			await dialog.getByRole("button", { name: "Done" }).click();
			await expect(setupSection(page).locator('[data-step="connectors"]')).toHaveCount(0);
			await expect(connectorsSection(page).locator('[data-slot="shared-connector"]')).toHaveCount(1);
		});

		await test.step("Owner adds an API-key workspace connector", async () => {
			await connectorsSection(page).getByRole("button", { name: "Add connector" }).click();
			const dialog = page.getByRole("dialog");
			await dialog.getByLabel("Server URL").fill(KEY);
			await expect(dialog.getByText(/Uses an API key\./)).toBeVisible();
			await dialog.getByRole("textbox", { name: /^Name/ }).fill("Shop Key");
			await dialog.getByRole("button", { name: "Add connector", exact: true }).click();
			await expect(dialog.getByText("Shop Key added")).toBeVisible();
			await dialog.getByRole("button", { name: "Done" }).click();
			await expect(connectorsSection(page).locator('[data-slot="shared-connector"]')).toHaveCount(2);
		});

		// 2. Member (Can ask) opens the workspace: sees both with Authenticate buttons, no clutter, no editor actions.
		await member.page.goto(`/?w=${workspace.slug}`);
		const memberSection = connectorsSection(member.page);
		await expect(memberSection).toBeVisible();
		await expect(memberSection.locator('[data-slot="connectors-pending"]')).toHaveCount(0);
		await expect(memberSection.getByRole("button", { name: "Add connector" })).toHaveCount(0);

		const oauthRow = memberSection.locator('[data-slot="shared-connector"]', { hasText: "Shop OAuth" });
		const keyRow = memberSection.locator('[data-slot="shared-connector"]', { hasText: "Shop Key" });
		await expect(oauthRow.getByRole("button", { name: "Authenticate" })).toBeVisible();
		await expect(keyRow.getByRole("button", { name: "Authenticate" })).toBeVisible();
		await expect(oauthRow).not.toContainText("127.0.0.1");
		await expect(keyRow).not.toContainText("127.0.0.1");

		// 3. Member authenticates OAuth connector via popup -> Authenticate transitions to Switch.
		await test.step("Member authenticates OAuth connector with their own account", async () => {
			await oauthRow.getByRole("button", { name: "Authenticate" }).click();
			await expect(oauthRow).toHaveAttribute("data-status", "connected", { timeout: 15_000 });
			await expect(oauthRow.getByRole("button", { name: "Authenticate" })).toHaveCount(0);
			await expect(oauthRow.getByRole("switch", { name: "Use Shop OAuth in this workspace" })).toBeChecked();
			await expect(oauthRow).not.toContainText("127.0.0.1");
			await expect(oauthRow).not.toContainText("tools on");
		});

		// 4. Member authenticates API-key connector (wrong key refused, right key connects).
		await test.step("Member authenticates API-key connector with their own key", async () => {
			await keyRow.getByRole("button", { name: "Authenticate" }).click();
			const authDialog = member.page.getByRole("dialog", { name: "Authenticate with Shop Key" });
			const keyField = authDialog.getByLabel("Value of Authorization");
			await keyField.fill("Bearer wrong-key");
			await authDialog.getByRole("button", { name: "Authenticate" }).click();
			await expect(authDialog.getByRole("alert")).toContainText("The server refused the sign-in or the key.");

			await keyField.fill(`Bearer ${SHOP_KEY}`);
			await authDialog.getByRole("button", { name: "Authenticate" }).click();
			await expect(authDialog).toHaveCount(0);
			await expect(keyRow).toHaveAttribute("data-status", "connected");
			await expect(keyRow).not.toContainText("127.0.0.1");
			await expect(keyRow).not.toContainText("tools on");
		});

		// 5. Member uses authenticated workspace connector in a workspace chat (read tool + write approval with Always allow).
		await test.step("Member runs workspace connector tools in a workspace chat", async () => {
			const order = orderNumber();
			await fake.chat({
				match: order,
				steps: [
					{ toolCalls: [call("shop_oauth__find_order", { order })] },
					{ toolCalls: [call("shop_key__add_note", { order, note: "Gift wrap" })] },
					{ text: `Checked and noted order ${order}.` },
				],
			});

			const field = workspacePage.field(member.page);
			await field.fill(`Look up and note order ${order}`);
			await field.press("Enter");
			await expect(member.page).toHaveURL(/[?&]t=/);

			await expect(member.page.getByText("Allow Ponder to use Shop Key: Add note?")).toBeVisible();
			await member.page.getByRole("button", { name: "Always allow" }).click();
			await expect(chat.reply(member.page)).toContainText(`Checked and noted order ${order}.`);
			await chat.idle(member.page);

			const calls = await serverCalls(member.page, order);
			expect(calls.some((entry) => entry.server === "key" && entry.tool === "add_note")).toBe(true);
		});

		// 6. Owner removes Shop Key from workspace -> disappears for member.
		await test.step("Owner removes a connector and member no longer sees it", async () => {
			const ownerKeyRow = connectorsSection(page).locator('[data-slot="shared-connector"]', { hasText: "Shop Key" });
			await ownerKeyRow.getByRole("button", { name: "Actions for Shop Key" }).click();
			await page.getByRole("menuitem", { name: "Remove from workspace" }).click();
			await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
			await expect(connectorsSection(page).locator('[data-slot="shared-connector"]')).toHaveCount(1);

			await member.page.goto(`/?w=${workspace.slug}`);
			await expect(connectorsSection(member.page).locator('[data-slot="shared-connector"]')).toHaveCount(1);
			await expect(connectorsSection(member.page)).not.toContainText("Shop Key");
		});
	} finally {
		await member.context.close();
	}
});

test("no-auth workspace connector works immediately for members without authentication", async ({ page, browser, db, fake }) => {
	const member = await newPerson(browser, db, fake, "ws-conn-open");
	try {
		const workspace = await createWorkspace(page, "Open Tools");
		await share(page, workspace.id, [{ userId: member.person.id, access: "ask" }]);

		await page.goto(`/?w=${workspace.slug}`);
		await setupSection(page).getByRole("button", { name: "Add connector" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Server URL").fill(OPEN);
		await expect(dialog.getByText(/No sign-in needed\./)).toBeVisible();
		await dialog.getByRole("button", { name: "Add connector", exact: true }).click();
		await expect(dialog.getByText("Test Shop is connected")).toBeVisible();
		await dialog.getByRole("button", { name: "Done" }).click();

		await member.page.goto(`/?w=${workspace.slug}`);
		const row = connectorsSection(member.page).locator('[data-slot="shared-connector"]', { hasText: "Test Shop" });
		await expect(row).toHaveAttribute("data-status", "connected");
		await expect(row.getByRole("button", { name: "Authenticate" })).toHaveCount(0);
		await expect(row.getByRole("switch", { name: "Use Test Shop in this workspace" })).toBeChecked();
		await expect(row).not.toContainText("127.0.0.1");
		await expect(row).not.toContainText("tools on");
	} finally {
		await member.context.close();
	}
});
