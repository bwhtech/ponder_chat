import type { Page } from "@playwright/test";
import { chat, expect, test, type Fake } from "../fixtures.ts";

/** The model's questions (server/ask-user.ts): the reply stops at them, and the answers carry it on. */
const card = (page: Page) => page.locator('[data-slot="tool-questionnaire"]');
const summary = (page: Page) => page.locator('[data-slot="questionnaire-summary"]');

const input = {
	title: "About the volunteer day",
	questions: [
		{
			id: "place",
			question: "Where should it be?",
			kind: "single",
			options: [
				{ value: "park", label: "Riverside Park", description: "Free, needs a permit" },
				{ value: "hall", label: "Community hall" },
			],
		},
		{ id: "people", question: "How many people do you expect?", kind: "number" },
	],
};

async function ask(page: Page, fake: Fake, prompt: string) {
	await fake.chat({ match: prompt, steps: [{ toolCalls: [{ name: "ask_user", input }] }, { text: "Riverside Park for 40 it is." }] });
	await page.goto("/");
	await chat.send(page, prompt);
	await expect(card(page)).toBeVisible();
	await chat.idle(page);
}

test("the model asks, and the reply goes on with the answers, once", async ({ page, person, fake }) => {
	const prompt = `Plan a volunteer day ${person.id.slice(0, 6)}`;
	await ask(page, fake, prompt);
	expect(await fake.calls(prompt)).toHaveLength(1);

	// The questions wait on the server, not in this page.
	await page.reload();
	await expect(card(page)).toContainText("Where should it be?");
	await card(page).getByText("Riverside Park").click();
	await card(page).getByRole("button", { name: "Next" }).click();
	await card(page).getByRole("textbox").or(card(page).getByRole("spinbutton")).first().fill("40");
	await card(page).getByRole("button", { name: "Submit" }).click();

	await expect(chat.reply(page)).toContainText("Riverside Park for 40 it is.");
	await chat.idle(page);
	await expect(card(page)).toHaveCount(0);
	const calls = await fake.calls(prompt);
	expect(calls).toHaveLength(2);
	const told = JSON.stringify(calls[1].messages);
	expect(told).toContain("park");
	expect(told).toContain("40");

	await page.reload();
	await expect(summary(page)).toContainText("Riverside Park");
	await expect(chat.messages(page)).toHaveCount(2);
});

test("Not now sends nothing, and the next message says the questions went unanswered", async ({ page, person, fake }) => {
	const prompt = `Plan a food drive ${person.id.slice(0, 6)}`;
	await ask(page, fake, prompt);
	await card(page).getByRole("button", { name: "Not now" }).click();
	await expect(card(page)).toHaveCount(0);
	await expect(chat.field(page)).toBeFocused();
	expect(await fake.calls(prompt)).toHaveLength(1);

	const next = `Pick for me ${person.id.slice(0, 6)}`;
	await fake.chat({ match: next, steps: [{ text: "The community hall, then." }] });
	await chat.send(page, next);
	await expect(chat.reply(page)).toContainText("The community hall, then.");
	const [call] = await fake.calls(next);
	expect(JSON.stringify(call.messages)).toMatch(/did not (want to )?answer/);
});
