import { chat, expect, jsonOf, test } from "../fixtures.ts";
import { createWorkspace } from "../workspaces.ts";

test.beforeEach(async ({ person, page }) => {
	void person;
	await page.goto("/");
});

test("streams a reply in Markdown, and keeps the chat after a reload", async ({ page, fake }) => {
	await fake.chat({
		match: "planets table",
		steps: [
			{
				text: [
					"Here are three planets.",
					"",
					"| Planet | Moons |",
					"| --- | --- |",
					"| Earth | 1 |",
					"| Mars | 2 |",
					"| Jupiter | 95 |",
				].join("\n"),
			},
		],
	});

	await chat.send(page, "Show me a planets table");
	const reply = chat.reply(page);
	await expect(reply.locator("table")).toContainText("Jupiter");
	await chat.idle(page);

	// The fake names the chat from the message's first words (thread-title.ts).
	await expect(page.getByRole("navigation").getByText("Show me a planets table")).toBeVisible();

	await page.reload();
	await expect(chat.messages(page)).toHaveCount(2);
	await expect(chat.reply(page).locator("table")).toContainText("Jupiter");
});

test("the field is empty once the message is sent", async ({ page }) => {
	await chat.send(page, "Hello there");
	await expect(chat.reply(page)).toContainText("You said: Hello there");
	await expect(chat.field(page)).toHaveValue("");
});

test("a finished reply suggests what to ask next, and a suggestion sends", async ({ page }) => {
	await chat.send(page, "Tell me about tides");
	await chat.idle(page);
	const suggestion = chat.reply(page).getByRole("button", { name: "What are the trade-offs?" });
	await expect(suggestion).toBeVisible();

	await suggestion.click();
	await expect(chat.reply(page)).toContainText("You said: What are the trade-offs?");
	await chat.idle(page);
	await expect(chat.messages(page)).toHaveCount(4);
});

test("the server sends each suggestion as soon as it is written", async ({ page }) => {
	const asked = page.waitForResponse((response) => response.url().endsWith("/suggestions") && response.request().method() === "POST");
	await chat.send(page, "Tell me about tides");
	const lines = (await (await asked).text()).trim().split("\n");
	expect(lines.map((line) => (JSON.parse(line) as { suggestions: string[] }).suggestions)).toEqual([
		["Give me a worked example"],
		["Give me a worked example", "What are the trade-offs?"],
		["Give me a worked example", "What are the trade-offs?", "Explain it more simply"],
	]);
});

test("a new chat starts on Auto, which picks from Ponder's models", async ({ page, fake }) => {
	await expect(page.getByRole("button", { name: "Model: Auto" })).toBeVisible();
	await chat.send(page, "Who answers this, auto test?");
	await expect(chat.reply(page)).toContainText("You said:");
	await chat.idle(page);
	// Under Auto the reply names the model Auto picked.
	await expect(chat.reply(page).locator('[data-slot="reply-model"]')).toHaveText("Claude Haiku 5.5");
	await page.reload();
	await expect(chat.reply(page).locator('[data-slot="reply-model"]')).toHaveText("Claude Haiku 5.5");

	const [call] = await fake.calls("auto test");
	expect(call.model).toBe("openrouter/auto");
	expect(call.system).toContain("You run on a model that OpenRouter's Auto Router picks");
	expect(call.provider).toMatchObject({ zdr: true, data_collection: "deny" });
	const router = call.plugins.find((plugin) => (plugin as { id: string }).id === "auto-router") as { allowed_models: string[]; cost_tier: string };
	// Admins set it (admin.spec.ts changes it for a moment, so only its presence here).
	expect(["low", "medium", "high"]).toContain(router.cost_tier);
	expect(router.allowed_models).toContain("anthropic/claude-haiku-5.5");
	expect(router.allowed_models).not.toContain("openrouter/auto");
	// The chat is the session, so Auto keeps a chat on one model where it can.
	expect(call.sessionId).toBe(new URL(page.url()).searchParams.get("t"));
});

test("an Auto reply stays on the model that answered, through its tool steps", async ({ page, fake }) => {
	await fake.chat({ match: "pinned test", steps: [{ toolCalls: [{ name: "web_search", input: { query: "pinned" } }] }, { text: "Found it." }] });
	await chat.send(page, "Search this, pinned test");
	await expect(chat.reply(page)).toContainText("Found it.");
	await chat.idle(page);

	const calls = await fake.calls("pinned test");
	// The second call carries the first call's tool call and its signed reasoning, so it goes to the model that wrote them.
	expect(calls.map((call) => call.model)).toEqual(["openrouter/auto", "anthropic/claude-haiku-5.5"]);
	expect(calls[1].plugins).not.toContainEqual(expect.objectContaining({ id: "auto-router" }));
});

test("asks the model the person picked", async ({ page, fake }) => {
	await page.getByRole("button", { name: /^Model:/ }).click();
	await page.getByRole("option", { name: /Claude Haiku 5\.5/ }).click();

	await chat.send(page, "Which model are you, picker test?");
	await expect(chat.reply(page)).toContainText("You said:");
	await chat.idle(page);
	await expect(chat.reply(page).locator('[data-slot="reply-model"]')).toHaveText("Claude Haiku 5.5");

	const [call] = await fake.calls("picker test");
	expect(call.model).toBe("anthropic/claude-haiku-5.5");
	expect(call.system).toContain("You run on Claude Haiku 5.5");
	// Only to endpoints that keep no data (server/openrouter/OpenRouter.ts).
	expect(call.provider).toMatchObject({ zdr: true, data_collection: "deny" });
});

test("the model list drops the hover when the pointer leaves it", async ({ page }) => {
	const model = page.getByRole("button", { name: /^Model:/ });
	await model.click();
	const haiku = page.getByRole("option", { name: /Claude Haiku 5\.5/ });
	await haiku.hover();
	await expect(haiku).toHaveAttribute("data-highlighted");

	await page.mouse.move(5, 5);
	await expect(haiku).not.toHaveAttribute("data-highlighted");
	await expect(page.locator("[role=option][data-state=checked]")).toHaveAttribute("data-highlighted");
});

test("sends the earlier turns with a follow-up", async ({ page, fake }) => {
	await chat.send(page, "First question, follow-up test");
	await chat.idle(page);
	await chat.send(page, "Second question, follow-up test");
	await expect(chat.reply(page)).toContainText("You said: Second question");

	const calls = await fake.calls("Second question");
	const sent = JSON.stringify(calls[0].messages);
	expect(sent).toContain("First question");
	expect(sent).toContain("You said: First question");
});

test("Stop ends a reply that is still streaming", async ({ page, fake }) => {
	await fake.chat({ match: "long story", steps: [{ text: "Once upon a time ".repeat(200), delayMs: 100 }] });

	await chat.send(page, "Tell me a long story");
	await expect(chat.reply(page)).toContainText("Once upon a time");
	await chat.stop(page).click();
	await chat.idle(page);
	await expect(chat.submit(page)).toHaveAttribute("aria-label", "Send");

	// What came before Stop is kept, and the rest never comes.
	const kept = await chat.reply(page).innerText();
	expect(kept.length).toBeLessThan("Once upon a time ".repeat(200).length);
	await page.waitForTimeout(1000);
	expect(await chat.reply(page).innerText()).toBe(kept);
});

test("a failed reply shows Retry, and Retry answers", async ({ page, fake }) => {
	await fake.chat({ match: "flaky model", steps: [{ error: { status: 400, message: "The provider refused the request." } }] });

	await chat.send(page, "Ask the flaky model");
	const alert = page.getByText("Something went wrong");
	await expect(alert).toBeVisible();

	await fake.chat({ match: "flaky model", steps: [{ text: "It works now." }] });
	await page.getByRole("button", { name: "Retry", exact: true }).click();
	await expect(chat.reply(page)).toContainText("It works now.");
	await expect(alert).toHaveCount(0);
});

test("New chat starts an empty chat", async ({ page }) => {
	await chat.send(page, "A chat to leave");
	await chat.idle(page);
	await page.getByRole("button", { name: "New chat", exact: true }).click();
	await expect(page.getByText("What's on your mind?")).toBeVisible();
	await expect(chat.messages(page)).toHaveCount(0);
});

test("a chat keeps every message after a workspace page, and sends with all of them", async ({ page, person, fake }) => {
	test.setTimeout(60_000);
	const name = `Returns ${person.id.slice(0, 6)}`;
	await createWorkspace(page, name);
	// The new workspace shows in the list after a reload.
	await page.reload();
	// A reply that fails, and Retry: the chat's messages are a new list from then on.
	await fake.chat({ match: "First question, return test", steps: [{ error: { status: 400, message: "The provider refused the request." } }] });
	await chat.send(page, "First question, return test");
	await expect(page.getByText("Something went wrong")).toBeVisible();
	await fake.chat({ match: "First question, return test", steps: [{ text: "It works now." }] });
	await page.getByRole("button", { name: "Retry", exact: true }).click();
	await expect(chat.reply(page)).toContainText("It works now.");
	await chat.idle(page);
	const id = new URL(page.url()).searchParams.get("t")!;
	await chat.send(page, "Second question, return test");
	await expect(chat.reply(page)).toContainText("You said: Second question");
	await chat.idle(page);
	await expect(chat.messages(page)).toHaveCount(4);

	const workspaceRow = page.locator('[data-slot="workspace-rows"]').getByRole("button", { name, exact: true });
	const threadRow = page.getByRole("navigation", { name: "Threads" }).getByText("First question, return test");
	const workspaceHeading = page.getByRole("heading", { name, level: 1 });
	const openWorkspace = async () => {
		await workspaceRow.click();
		await expect(workspaceHeading).toBeVisible();
	};
	const ways: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
		["a workspace page, then the chat in the list", openWorkspace, () => threadRow.click()],
		["a workspace page, then Back", openWorkspace, () => page.goBack()],
	];
	for (const [title, away, back] of ways) {
		await test.step(title, async () => {
			await away();
			await back();
			await expect(page).toHaveURL(new RegExp(`[?&]t=${id}`));
			await expect(chat.messages(page)).toHaveCount(4);
		});
	}

	// The next reply goes on from all 4 messages, and the server keeps 6.
	await chat.send(page, "Third question, return test");
	await expect(chat.reply(page)).toContainText("You said: Third question");
	await chat.idle(page);
	const saved = async () => (await jsonOf<{ messages: unknown[] }>(await page.request.get(`/api/threads/${id}`))).messages.length;
	await expect.poll(saved).toBe(6);
});

test("a message from a second tab that is behind deletes nothing, and comes back to its field", async ({ page, context }) => {
	await chat.send(page, "First message, two tabs");
	await expect(chat.reply(page)).toContainText("You said: First message");
	await chat.idle(page);
	await expect.poll(() => new URL(page.url()).searchParams.get("t")).toBeTruthy();
	const threadId = new URL(page.url()).searchParams.get("t")!;

	const other = await context.newPage();
	await other.goto(page.url());
	await expect(chat.messages(other)).toHaveCount(2);

	// The first tab sends again; the second tab still shows the chat as it was.
	await chat.send(page, "From the first tab");
	await expect(chat.reply(page)).toContainText("You said: From the first tab");
	await chat.idle(page);
	await expect(chat.messages(other)).toHaveCount(2);

	// Not chat.send: the message shows only until the server's answer comes, so the wait for it can miss it.
	await chat.field(other).fill("From the second tab");
	await chat.field(other).press("Enter");
	// The second tab loads the chat as it is saved, and its message goes back in the field to send again.
	await expect(chat.messages(other).filter({ hasText: "From the first tab" }).first()).toBeVisible();
	await expect(chat.field(other)).toHaveValue("From the second tab");
	await expect(chat.messages(other)).toHaveCount(4);

	const saved = JSON.stringify((await jsonOf<{ messages: unknown[] }>(await page.request.get(`/api/threads/${threadId}`))).messages);
	expect(saved).toContain("From the first tab");
	expect(saved).not.toContain("From the second tab");
	await other.close();
});

test("copy under a message puts its text on the clipboard", async ({ page }) => {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await chat.send(page, "Copy this question back");
	await chat.idle(page);

	await page.locator('[data-slot="prompt-actions"]').getByRole("button", { name: "Copy" }).click();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Copy this question back");
});

test("retry asks the same message again and puts the new reply in place of the last one", async ({ page, fake }) => {
	await chat.send(page, "Retry this question");
	await chat.idle(page);

	await chat.reply(page).getByRole("button", { name: "Retry" }).click();
	await chat.idle(page);
	expect(await fake.calls("Retry this question")).toHaveLength(2);
	await expect(chat.messages(page)).toHaveCount(2);

	await page.reload();
	await expect(chat.messages(page)).toHaveCount(2);
});

test("edit puts new text in place of the last message and asks again", async ({ page, fake }) => {
	await chat.send(page, "Edit this question");
	await chat.idle(page);

	await page.locator('[data-slot="prompt-actions"]').getByRole("button", { name: "Edit" }).click();
	const edit = page.locator('[data-slot="prompt-edit"]');
	await edit.getByRole("textbox", { name: "Edit message" }).fill("Edited question");
	await edit.getByRole("button", { name: "Send" }).click();
	await expect(chat.reply(page)).toContainText("You said: Edited question");
	await chat.idle(page);
	expect(await fake.calls("Edited question")).toHaveLength(1);
	await expect(chat.messages(page)).toHaveCount(2);

	await page.reload();
	await expect(page.locator('[data-slot="message"][data-role="user"]')).toHaveText(/Edited question/);
});

test("a reply shows the time it ended, also after a reload", async ({ page }) => {
	await chat.send(page, "What time is this reply?");
	await chat.idle(page);
	await expect(chat.reply(page).locator('[data-slot="reply-time"]')).toHaveText(/\d{1,2}:\d{2} (AM|PM)$/);

	await page.reload();
	await expect(chat.reply(page).locator('[data-slot="reply-time"]')).toHaveText(/\d{1,2}:\d{2} (AM|PM)$/);
});

test("a reply shows how long the model thought, also after a reload", async ({ page, fake }) => {
	await fake.chat({ match: "think it over", steps: [{ reasoning: "Weighing the options one by one.", text: "Here is my answer.", delayMs: 200 }] });
	await chat.send(page, "Please think it over");
	await chat.idle(page);
	await expect(chat.reply(page).getByText(/^Thought for \d+s$/)).toBeVisible();

	await page.reload();
	await expect(chat.reply(page).getByText(/^Thought for \d+s$/)).toBeVisible();
});
