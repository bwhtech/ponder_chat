import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A server that crashes (SIGKILL) on all 3 model attempts.
 * README, "Durable replies".
 */
const { server, setUp, runOf, modelCalls } = durableServer(5, "crash_attempts");

test("a model call that a crash cuts on all 3 attempts ends the reply with Retry", async ({ page, fake }, testInfo) => {
	const { person, tag, words } = await setUp(page, fake, testInfo.title);
	await fake.chat({ match: tag, steps: [{ text: words, delayMs: 250 }] });

	await chat.send(page, `Tell the ${tag} story`);
	for (let attempt = 1; attempt <= 3; attempt++) {
		await expect.poll(async () => (await fake.calls(tag)).length, { timeout: 30_000 }).toBe(attempt);
		// Some of the attempt's words are written before the crash.
		await page.waitForTimeout(1_000);
		await server.stop("SIGKILL");
		await server.start();
	}

	// The runtime does not start a 4th attempt: the reply ends, saved as failed.
	await expect.poll(() => runOf(person), { timeout: 30_000 }).toEqual({ finished: true, failed: true, cancelled: false });
	await page.reload();
	await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
	expect(await fake.calls(tag)).toHaveLength(3);
	await expect.poll(() => modelCalls(person)).toEqual(Array(3).fill({ finish_reason: "interrupted", cost_usd: 0.0002, charged: false }));
});
