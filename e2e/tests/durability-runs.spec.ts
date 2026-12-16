import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A run that the workflow runtime ends without Ponder: failed or cancelled.
 * README, "Durable replies".
 */
const { startSlowReply, endRun, runOf, modelCalls } = durableServer(3, "runs");

test("a run that fails without saving its reply is finished, and the page offers Retry", async ({ page, fake }, testInfo) => {
	const { person, tag } = await startSlowReply(page, fake, testInfo.title);
	// The workflow runtime fails the run outside chatTurn, as a replay that diverged after a deploy does.
	await endRun(person, { eventType: "run_failed", eventData: { error: new TextEncoder().encode("diverged"), errorCode: "REPLAY_DIVERGENCE" } });

	await expect.poll(() => runOf(person), { timeout: 30_000 }).toEqual({ finished: true, failed: true, cancelled: false });
	// The page that follows the reply stops, and offers Retry, without a reload: the sweep ended the run's stream.
	await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
	await expect(chat.stop(page)).toHaveCount(0);
	await page.reload();
	await expect(chat.reply(page)).toContainText(`${tag}-3`);
	await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
	await expect(chat.stop(page)).toHaveCount(0);
	// The call in flight is settled, so it is uncharged and the sweep gets its cost.
	await expect.poll(async () => (await modelCalls(person)).some((call) => call.finish_reason === "started")).toBe(false);
});

test("a run cancelled without saving its reply is finished as stopped, with no Retry", async ({ page, fake }, testInfo) => {
	const { person, tag } = await startSlowReply(page, fake, testInfo.title);
	// Stop cancelled the run, and the server stopped before it saved the reply.
	await endRun(person, { eventType: "run_cancelled" });

	await expect.poll(() => runOf(person), { timeout: 30_000 }).toEqual({ finished: true, failed: false, cancelled: true });
	// The page that follows the reply stops without a reload.
	await expect(chat.stop(page)).toHaveCount(0);
	await expect(page.getByText("Something went wrong")).toHaveCount(0);
	await page.reload();
	await expect(chat.reply(page)).toContainText(`${tag}-3`);
	await expect(page.getByText("Something went wrong")).toHaveCount(0);
	await expect(chat.stop(page)).toHaveCount(0);
	// The call in flight is charged what OpenRouter billed, once the sweep has its cost.
	await expect.poll(async () => (await modelCalls(person)).some((call) => call.finish_reason === "stopped" && call.charged && call.cost_usd !== null), { timeout: 30_000 }).toBe(true);
});
