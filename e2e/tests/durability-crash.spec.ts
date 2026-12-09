import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A server that crashes (SIGKILL) during a model call.
 * README, "Durable replies".
 * Split from connector and 3-attempt crash specs so each durability file stays under 20 seconds.
 */
const { server, setUp, expectWholeReply, modelCalls } = durableServer(0, "crash");

test("a reply goes on after its server crashes in the middle of a model call", async ({ page, fake }, testInfo) => {
	const { person, tag, words } = await setUp(page, fake, testInfo.title);
	await fake.chat({ match: tag, steps: [{ text: words, delayMs: 250 }] });

	await chat.send(page, `Tell the ${tag} story`);
	await expect(chat.reply(page)).toContainText(`${tag}-3`);
	await server.stop("SIGKILL");
	await server.start();

	await expectWholeReply(page, tag);
	expect(await fake.calls(tag)).toHaveLength(2);
	// The cut call is kept with what OpenRouter billed (from its generation API, by the sweep), and costs no credits.
	await expect.poll(() => modelCalls(person)).toEqual([
		{ finish_reason: "interrupted", cost_usd: 0.0002, charged: false },
		{ finish_reason: "stop", cost_usd: 0.0002, charged: true },
	]);
});
