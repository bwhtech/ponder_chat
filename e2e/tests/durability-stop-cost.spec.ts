import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * Stopping a reply keeps the stopped call's cost and charges it.
 * README, "Durable replies".
 */
const { setUp, modelCalls } = durableServer(6, "stop_cost");

test("Stop keeps the stopped call's cost, and charges it", async ({ page, fake }, testInfo) => {
	const { person, tag, words } = await setUp(page, fake, testInfo.title);
	await fake.chat({ match: tag, steps: [{ text: words, delayMs: 150, cost: 0.0003 }] });

	await chat.send(page, `Tell the ${tag} story`);
	await expect(chat.reply(page)).toContainText(`${tag}-3`);
	await chat.stop(page).click();
	await chat.idle(page);

	// The call runs to its end on OpenRouter: its row gets the cost, and the person is charged it.
	await expect.poll(() => modelCalls(person), { timeout: 30_000 }).toEqual([{ finish_reason: "stopped", cost_usd: 0.0003, charged: true }]);
});
