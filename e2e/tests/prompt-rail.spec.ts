import type { Page } from "@playwright/test";
import type postgres from "postgres";
import { chat, expect, test } from "../fixtures.ts";

/**
 * The prompt rail (web/PromptRail.vue): a mark for each message the person sent, down the left
 * of a long chat. Hovering a mark previews that turn; a click scrolls to it.
 */

const rail = (page: Page) => page.locator('[data-slot="prompt-rail"]');
const marks = (page: Page) => page.locator('[data-slot="prompt-rail-mark"]');
const preview = (page: Page) => page.locator('[data-slot="prompt-rail-preview"]');
const row = (page: Page, id: string) => page.locator(`[data-slot="message-scroller-item"][data-message-id="${id}"]`);

/** A topic for each turn, so each prompt and reply has words no other turn has. */
const TOPICS = ["tides", "glaciers", "volcanoes", "monsoons", "comets", "coral reefs", "deserts", "auroras"];

/** A long reply in Markdown: a bold lead, then paragraphs, so the chat scrolls. */
function replyFor(topic: string) {
	const paragraph = `More about ${topic}: each part of this answer goes on for a while, so that one turn takes most of the screen and the chat has to scroll to show every turn of it.`;
	return [`**${topic} explained** in plain words.`, ...Array.from({ length: 6 }, () => paragraph)].join("\n\n");
}

/** Saves a chat of `turns` turns, each a prompt and a long reply, and returns its ids. */
async function seedChat(db: postgres.Sql, owner: string, turns: number) {
	const id = `rail-${owner}-${turns}`;
	const messages = TOPICS.slice(0, turns).flatMap((topic, index) => [
		{ id: `${id}-u${index}`, role: "user", parts: [{ type: "text", text: `Tell me about ${topic}, rail ${index + 1}` }] },
		{ id: `${id}-a${index}`, role: "assistant", parts: [{ type: "text", text: replyFor(topic) }] },
	]);
	await db`insert into threads (id, owner, title, messages) values (${id}, ${owner}, ${"Rail chat"}, ${db.json(messages)})`;
	return { id, firstPrompt: `${id}-u0` };
}

/** Moves the mouse onto mark `index`. The marks take no pointer events: the rail's button over them does. */
async function pointAt(page: Page, index: number) {
	const box = (await marks(page).nth(index).boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/** How far the row's top is below the top of the chat's scroller. */
async function offsetFromTop(page: Page, id: string) {
	const viewport = await page.locator('[data-slot="message-scroller-viewport"]').boundingBox();
	const target = await row(page, id).boundingBox();
	return viewport && target ? target.y - viewport.y : Number.NaN;
}

/** Opens a chat of 8 turns, longer than its first page, and clicks the mark of the first prompt, above "Show earlier messages". */
async function jumpAboveEarlier({ page, person, db }: { page: Page; person: { id: string }; db: postgres.Sql }) {
	const { id, firstPrompt } = await seedChat(db, person.id, 8);
	await page.goto(`/?t=${id}`);
	const earlier = page.getByRole("button", { name: /Show earlier messages/ });
	await expect(earlier).toBeVisible();
	await expect(row(page, firstPrompt)).toHaveCount(0);

	// The rail has every prompt, the hidden ones too.
	await expect(marks(page)).toHaveCount(8);
	await pointAt(page, 0);
	await expect(preview(page)).toContainText("Tell me about tides, rail 1");
	await expect(preview(page)).toContainText("tides explained in plain words.");

	await page.mouse.down();
	await page.mouse.up();
	await expect(row(page, firstPrompt)).toBeInViewport();
	await expect.poll(() => offsetFromTop(page, firstPrompt)).toBeGreaterThanOrEqual(0);
	await expect.poll(() => offsetFromTop(page, firstPrompt)).toBeLessThan(80);
	await expect(earlier).toHaveCount(0);
	await expect(chat.messages(page)).toHaveCount(16);
}

test.describe("on a desktop", () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test("shows a mark per prompt; hovering one previews its turn, and a click scrolls to it", async ({ page, person, db }) => {
		const { id, firstPrompt } = await seedChat(db, person.id, 5);
		await page.goto(`/?t=${id}`);
		await expect(chat.messages(page)).toHaveCount(10);

		await expect(marks(page)).toHaveCount(5);
		await expect(marks(page).first()).toBeVisible();
		// The chat opens at its end: the last turn is on screen, the first is not.
		await expect(marks(page).last()).toHaveAttribute("data-in-view", "true");
		await expect(marks(page).first()).not.toHaveAttribute("data-in-view", "true");
		await expect(row(page, firstPrompt)).not.toBeInViewport();
		await expect(preview(page)).toHaveCount(0);

		await pointAt(page, 0);
		await expect(preview(page)).toBeVisible();
		await expect(preview(page)).toContainText("Tell me about tides, rail 1");
		// The reply's start, read as text: no Markdown marks.
		await expect(preview(page)).toContainText("tides explained in plain words.");
		await expect(preview(page)).not.toContainText("**");
		await expect(preview(page)).not.toContainText("glaciers");

		await page.mouse.down();
		await page.mouse.up();
		await expect(row(page, firstPrompt)).toBeInViewport();
		// It lands at the top of the chat, not merely somewhere on screen.
		await expect.poll(() => offsetFromTop(page, firstPrompt)).toBeGreaterThanOrEqual(0);
		await expect.poll(() => offsetFromTop(page, firstPrompt)).toBeLessThan(80);
		await expect(marks(page).first()).toHaveAttribute("data-in-view", "true");

		// Leaving the rail closes the preview.
		await page.mouse.move(720, 450);
		await expect(preview(page)).toHaveCount(0);
	});

	test("a click on a mark above “Show earlier messages” renders that turn and scrolls to it", async ({ page, person, db }) => {
		await jumpAboveEarlier({ page, person, db });
	});

	test("a chat of two prompts has no rail marks", async ({ page, person, db }) => {
		const { id } = await seedChat(db, person.id, 2);
		await page.goto(`/?t=${id}`);
		await expect(chat.messages(page)).toHaveCount(4);
		await expect(marks(page)).toHaveCount(0);
	});
});

// With reduced motion the jump is instant, so a scroller that later holds the reader's old row in
// place would undo it (PromptRail.vue waits for that).
test.describe("on a desktop with reduced motion", () => {
	test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

	test("a click on a mark above “Show earlier messages” stays on that turn", async ({ page, person, db }) => {
		await jumpAboveEarlier({ page, person, db });
		// Still there after the scroller's next layout passes.
		await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
		expect(await offsetFromTop(page, `rail-${person.id}-8-u0`)).toBeLessThan(80);
	});
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("a long chat shows no rail", async ({ page, person, db }) => {
		const { id } = await seedChat(db, person.id, 5);
		await page.goto(`/?t=${id}`);
		await expect(chat.messages(page)).toHaveCount(10);
		// Hidden on a touch screen, and there is no room for marks beside the chat.
		await expect(rail(page)).toHaveCSS("display", "none");
		await expect(marks(page)).toHaveCount(0);
	});
});
