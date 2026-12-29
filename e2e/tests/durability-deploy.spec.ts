import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A server that a deploy stops (SIGTERM) during a model call.
 * README, "Durable replies".
 */
const { server, setUp, expectWholeReply } = durableServer(1, "deploy");

test("a reply goes on after a deploy stops its server in the middle of a model call", async ({ page, fake }, testInfo) => {
	const { tag, words } = await setUp(page, fake, testInfo.title);
	// Longer than the 10 seconds a stopping server waits for its work (server/startup.ts).
	await fake.chat({ match: tag, steps: [{ text: words, delayMs: 600 }] });

	await chat.send(page, `Tell the ${tag} story`);
	await expect(chat.reply(page)).toContainText(`${tag}-3`);
	await server.stop("SIGTERM");
	// Only the interrupted call needs to outlast shutdown. Stream the same words at normal speed on recovery.
	await fake.chat({ match: tag, steps: [{ text: words }] });
	await server.start();

	await expectWholeReply(page, tag);
	expect(await fake.calls(tag)).toHaveLength(2);
});
