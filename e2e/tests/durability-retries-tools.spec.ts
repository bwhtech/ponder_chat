import { durableServer } from "../durability.ts";
import { chat, expect, test } from "../fixtures.ts";

/**
 * A retried model call in a reply with tools keeps the steps before it.
 * README, "Durable replies".
 */
const { setUp, expectWholeReply, modelCalls } = durableServer(7, "retries_tools");

test("a model call tried again in a reply with tools keeps the steps before it", async ({ page, fake }, testInfo) => {
	const { person, tag, words } = await setUp(page, fake, testInfo.title);
	await fake.chat({
		match: tag,
		steps: [
			{ toolCalls: [{ name: "write_artifact", input: { id: `${tag}-notes`, kind: "document", title: `Notes ${tag}`, content: "- First" } }] },
			{ text: words, failFirst: 1, breakAfter: 5 },
		],
	});

	await chat.send(page, `Write the ${tag} notes`);

	await expectWholeReply(page, tag);
	// reset-step drops only the model call that was tried again, not the document before it.
	await expect(page.getByRole("button", { name: `Open Notes ${tag}` })).toBeVisible();
	expect(await fake.calls(tag)).toHaveLength(3);
	await expect.poll(() => modelCalls(person)).toEqual([
		{ finish_reason: "tool-calls", cost_usd: 0.0002, charged: true },
		{ finish_reason: "retried", cost_usd: 0.0002, charged: false },
		{ finish_reason: "stop", cost_usd: 0.0002, charged: true },
	]);
});
