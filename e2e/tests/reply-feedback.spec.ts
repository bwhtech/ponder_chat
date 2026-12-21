import { e2e } from "../env.ts";
import { chat, expect, jsonOf, randomIp, signIn, test, uniqueEmail } from "../fixtures.ts";

test("rates replies with thumbs up/down, persists across reload without busting thread cache, and deletes votes with the chat", async ({ page, person, fake, db, browser }) => {
	void person;
	await page.goto("/");

	// Pick a named model so the vote snapshots it cleanly.
	await page.getByRole("button", { name: /^Model:/ }).click();
	await page.getByRole("option", { name: /Claude Haiku 5\.5/ }).click();

	await chat.send(page, "First question, feedback test");
	await expect(chat.reply(page)).toContainText("You said: First question, feedback test");
	await chat.idle(page);

	const threadId = new URL(page.url()).searchParams.get("t")!;
	const actions = chat.reply(page).locator("[data-reply-actions]");
	const copy = actions.getByRole("button", { name: "Copy" });
	const up = actions.getByRole("button", { name: "Good response" });
	const down = actions.getByRole("button", { name: "Bad response" });

	await expect(copy).toBeVisible();
	await expect(up).toBeVisible();
	await expect(down).toBeVisible();
	// No "Share with support" or comment input.
	await expect(page.getByText(/share with support/i)).toHaveCount(0);

	// Copy, thumbs up, and thumbs down share one horizontal centerline and identical 28x28 button size.
	const [copyBox, upBox, downBox] = await Promise.all([copy.boundingBox(), up.boundingBox(), down.boundingBox()]);
	expect(copyBox && upBox && downBox).toBeTruthy();
	expect(Math.abs(copyBox!.height - upBox!.height)).toBeLessThanOrEqual(1);
	expect(Math.abs(upBox!.height - downBox!.height)).toBeLessThanOrEqual(1);
	expect(Math.abs(copyBox!.y + copyBox!.height / 2 - (upBox!.y + upBox!.height / 2))).toBeLessThanOrEqual(1);
	expect(Math.abs(upBox!.y + upBox!.height / 2 - (downBox!.y + downBox!.height / 2))).toBeLessThanOrEqual(1);

	// Wait for the run to finish saving the thread, then record its settled ETag.
	let etag = "";
	await expect
		.poll(async () => {
			const response = await page.request.get(`/api/threads/${threadId}`);
			const body = await jsonOf<{ running?: boolean; messages: unknown[] }>(response);
			etag = response.headers()["etag"] ?? "";
			return !body.running && body.messages.length === 2 && Boolean(etag);
		})
		.toBe(true);

	// Vote thumbs up -> active, persists across reload, and leaves thread ETag returning 304.
	const voteSaved = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await up.click();
	await expect(up).toHaveAttribute("aria-pressed", "true");
	await expect(down).toHaveAttribute("aria-pressed", "false");
	expect((await voteSaved).status()).toBe(200);

	const cached = await page.request.get(`/api/threads/${threadId}`, { headers: { "If-None-Match": etag } });
	expect(cached.status()).toBe(304);

	await page.reload();
	await expect(chat.reply(page).getByRole("button", { name: "Good response" })).toHaveAttribute("aria-pressed", "true");

	// Switch to thumbs down -> persists across reload.
	const switched = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await chat.reply(page).getByRole("button", { name: "Bad response" }).click();
	await expect(chat.reply(page).getByRole("button", { name: "Bad response" })).toHaveAttribute("aria-pressed", "true");
	await expect(chat.reply(page).getByRole("button", { name: "Good response" })).toHaveAttribute("aria-pressed", "false");
	expect((await switched).status()).toBe(200);

	await page.reload();
	await expect(chat.reply(page).getByRole("button", { name: "Bad response" })).toHaveAttribute("aria-pressed", "true");

	// Clicking the active thumb again removes the vote.
	const cleared = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "DELETE");
	await chat.reply(page).getByRole("button", { name: "Bad response" }).click();
	await expect(chat.reply(page).getByRole("button", { name: "Bad response" })).toHaveAttribute("aria-pressed", "false");
	expect((await cleared).status()).toBe(200);

	await page.reload();
	await expect(chat.reply(page).getByRole("button", { name: "Bad response" })).toHaveAttribute("aria-pressed", "false");
	await expect(chat.reply(page).getByRole("button", { name: "Good response" })).toHaveAttribute("aria-pressed", "false");

	// Re-vote on the first reply, then send a follow-up: the voted thumb on the older reply stays visible.
	const revote = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await chat.reply(page).getByRole("button", { name: "Good response" }).click();
	expect((await revote).status()).toBe(200);

	await chat.send(page, "Second question, feedback test");
	await expect(chat.reply(page)).toContainText("You said: Second question, feedback test");
	await chat.idle(page);

	// An older reply's buttons and model name hide until the reply is hovered; the newest reply's stay in view.
	const firstReply = page.locator('[data-slot="message"][data-role="assistant"]').first();
	const olderActions = firstReply.locator("[data-reply-actions]");
	await page.mouse.move(5, 5);
	await expect(olderActions).toHaveCSS("opacity", "0");
	await expect(chat.reply(page).locator("[data-reply-actions]")).toHaveCSS("opacity", "1");
	await firstReply.hover();
	await expect(olderActions).toHaveCSS("opacity", "1");
	await expect(firstReply.getByRole("button", { name: "Good response" })).toHaveAttribute("aria-pressed", "true");

	// Another signed-in person cannot read or change this thread's feedback.
	const firstMessageId = await firstReply.locator("..").getAttribute("message-id");
	const other = await browser.newContext({ baseURL: e2e.baseUrl, extraHTTPHeaders: { "cf-connecting-ip": randomIp() } });
	await signIn(await other.newPage(), db, fake, uniqueEmail("feedback stranger"));
	expect(await jsonOf<{ feedback: Record<string, string> }>(await other.request.get(`/api/threads/${threadId}/feedback`))).toEqual({ feedback: {} });
	if (firstMessageId) {
		expect((await other.request.put(`/api/threads/${threadId}/feedback/${firstMessageId}`, { data: { rating: "down" }, headers: { Origin: e2e.baseUrl } })).status()).toBe(404);
		expect((await other.request.delete(`/api/threads/${threadId}/feedback/${firstMessageId}`, { headers: { Origin: e2e.baseUrl } })).status()).toBe(404);
	}
	await other.close();

	// The trash keeps the chat's votes for a restore; deleting it for good cascades and deletes them in Postgres.
	const votes = async () => (await db<{ count: number }[]>`select count(*)::int as count from reply_feedback where thread_id = ${threadId}`)[0]?.count;
	expect((await page.request.delete(`/api/threads/${threadId}`, { headers: { Origin: e2e.baseUrl } })).status()).toBe(200);
	expect(await votes()).toBe(1);
	expect((await page.request.delete(`/api/trash/${threadId}`, { headers: { Origin: e2e.baseUrl } })).status()).toBe(200);
	expect(await votes()).toBe(0);
});

test("shows reply feedback counts and down share per model on the /admin overview", async ({ page, admin }) => {
	void admin;
	await page.goto("/");

	// Cast one thumbs up and one thumbs down on Claude Haiku 5.5, plus one thumbs down on GPT-6 Luna.
	await page.getByRole("button", { name: /^Model:/ }).click();
	await page.getByRole("option", { name: /Claude Haiku 5\.5/ }).click();

	const secretPrompt = "Private prompt text never shown to admin";
	await chat.send(page, secretPrompt);
	await expect(chat.reply(page)).toContainText(`You said: ${secretPrompt}`);
	await chat.idle(page);
	const threadId = new URL(page.url()).searchParams.get("t")!;

	const vote1 = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await chat.reply(page).getByRole("button", { name: "Good response" }).click();
	expect((await vote1).status()).toBe(200);

	await chat.send(page, "Second Haiku turn for admin overview");
	await expect(chat.reply(page)).toContainText("You said: Second Haiku turn");
	await chat.idle(page);

	const vote2 = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await chat.reply(page).getByRole("button", { name: "Bad response" }).click();
	expect((await vote2).status()).toBe(200);

	// Switch model to GPT-6 Luna for a third reply and downvote it.
	await page.getByRole("button", { name: /^Model:/ }).click();
	await page.getByRole("option", { name: /GPT-6 Luna/ }).click();
	await chat.send(page, "Luna turn for admin overview");
	await expect(chat.reply(page)).toContainText("You said: Luna turn");
	await chat.idle(page);

	const vote3 = page.waitForResponse((r) => r.url().includes(`/api/threads/${threadId}/feedback/`) && r.request().method() === "PUT");
	await chat.reply(page).getByRole("button", { name: "Bad response" }).click();
	expect((await vote3).status()).toBe(200);

	await page.goto("/admin/");
	const section = page.locator('[data-slot="reply-feedback"]');
	await expect(section).toBeVisible();
	await expect(section.getByRole("heading", { name: "Feedback" })).toBeVisible();
	await expect(section).toContainText(/up · .* down/);
	await expect(section.locator('[data-model="Claude Haiku 5.5"]')).toBeVisible();
	await expect(section.locator('[data-model="GPT-6 Luna"]')).toBeVisible();
	await expect(section.locator('[data-model="GPT-6 Luna"]')).toContainText("100%");
	await expect(page.getByText(secretPrompt)).toHaveCount(0);

	// Clean up the chat so parallel admin tests stay clean.
	await page.request.delete(`/api/threads/${threadId}`, { headers: { Origin: e2e.baseUrl } });
});
