import { e2e } from "../env.ts";
import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A server that crashes (SIGKILL) during a connector call.
 * README, "Durable replies".
 */
const { server, setUp, serverCalls } = durableServer(4, "crash_connector");

test("a connector call cut by a crash is not run again, and the model is told", async ({ page, fake }, testInfo) => {
	const { tag } = await setUp(page, fake, testInfo.title);
	const added = await page.request.post("/api/connectors", { data: { name: "Shop", url: `${e2e.mcpUrl}/open/mcp`, transport: "http", auth: "none" } });
	expect(added.ok(), await added.text()).toBe(true);
	const order = `SLOW${tag}`;
	await fake.chat({
		match: order,
		steps: [{ toolCalls: [{ name: "connector_call", input: { tool: "shop__find_order", input: { order } } }] }, { text: "I could not tell whether the lookup ran." }],
	});

	await page.goto("/");
	await chat.send(page, `Find order ${order}`);
	// The test server takes 6 seconds over a SLOW order (e2e/mcp/server.ts).
	await expect.poll(() => serverCalls(page, order)).toHaveLength(1);
	await server.stop("SIGKILL");
	await server.start();

	await expect(chat.reply(page)).toContainText("I could not tell whether the lookup ran.", { timeout: 60_000 });
	expect(await serverCalls(page, order)).toHaveLength(1);
	const [, second] = await fake.calls(order);
	expect(JSON.stringify(second.messages)).toContain("may or may not have taken effect");
});
