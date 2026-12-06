import type { Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { zonedRunText } from "../../shared/schedules.ts";
import type { SentEmail } from "../fake/script.ts";
import { chat, expect, jsonOf, test, type Fake } from "../fixtures.ts";

/**
 * Schedules in a browser (docs/schedules-plan.md, #110): a schedule asked for in a chat and
 * approved on its card, Settings → Schedules, Run now with its new unread chat, the run's
 * history, cost and email, and pause, resume and delete. The sweep runs every second in the
 * tests (e2e/ponder.ts), so a run settles and its email goes out at once.
 */

const ZONE = "Asia/Kolkata";

/** A word no other test's message has, so the fake's scripts of each test stay apart. */
const unique = (prefix: string) => `${prefix}${randomBytes(3).toString("hex")}`;

/** The next 7:30 AM in Kolkata (UTC+5:30, no daylight saving), as the card writes it. */
function nextKolkataHalfPastSeven() {
	const now = Date.now();
	const offset = 330 * 60_000;
	const local = new Date(now + offset);
	let at = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 7, 30) - offset;
	if (at <= now) at += 24 * 60 * 60_000;
	return zonedRunText(new Date(at).toISOString(), ZONE);
}

/** "Digest · 6 Dec": a run's chat title, on today's date in the schedule's zone. */
function runTitle(title: string) {
	const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: ZONE }).format(new Date());
	return `${title} · ${day}`;
}

test.beforeEach(async ({ person, page }) => {
	void person;
	await page.goto("/");
});

type Created = { schedule: { id: string } };

/** A daily schedule made through the API, for the tests that start from one that exists. */
async function createSchedule(page: Page, title: string, prompt: string) {
	const response = await page.request.post("/api/schedules", {
		data: { title, prompt, rule: { freq: "daily", hour: 7, minute: 30 }, timezone: ZONE, model: "auto", web: "off", workspaceId: null, notify: "every_run", includeReplyEmail: false },
	});
	expect(response.status(), await response.text()).toBe(201);
	return (await jsonOf<Created>(response)).schedule.id;
}

const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const scheduleRow = (page: Page, title: string) => settingsDialog(page).locator(`[data-schedule="${title}"]`);
const sidebarRow = (page: Page, title: string) => page.locator('[data-slot="thread-group"]').getByRole("button").filter({ hasText: title });

async function openSchedules(page: Page) {
	await page.goto("/?settings=schedules");
	await expect(settingsDialog(page).getByRole("heading", { name: "Schedules" })).toBeVisible();
}

/** Run now from the list, then the run's chat in the sidebar: titled, with the clock and the unread dot. */
async function runNow(page: Page, fake: Fake, title: string, prompt: string, reply: string) {
	await fake.chat({ match: prompt, steps: [{ text: reply, cost: 0.005 }] });
	await scheduleRow(page, title).getByRole("button", { name: `Run “${title}” now` }).click();
	await expect(page.getByText(`Running “${title}”`)).toBeVisible();
	// Settings is a modal: the sidebar is behind it until it closes.
	await settingsDialog(page).press("Escape");
	await expect(settingsDialog(page)).toHaveCount(0);
	const row = sidebarRow(page, runTitle(title));
	await expect(row).toBeVisible();
	await expect(row.getByRole("img", { name: "Scheduled" })).toBeVisible();
	await expect(row.getByRole("img", { name: "Unread" })).toBeVisible();
	return row;
}

test("a schedule asked for in a chat shows its card, is saved once approved, and is listed in Settings", async ({ page, fake }) => {
	const title = unique("Kolkata digest ");
	const ask = unique("schedule-ask-");
	const prompt = `List three facts about tea. ${unique("tea-")}`;
	await fake.chat({
		match: ask,
		steps: [
			{ toolCalls: [{ name: "create_schedule", input: { title, prompt, rule: { freq: "daily", hour: 7, minute: 30 }, timezone: ZONE } }] },
			{ text: "Your Schedule is set up." },
		],
	});

	await chat.send(page, `Every day at 7:30 AM Kolkata time, send me tea facts ${ask}`);

	// The card says in plain English what the person approves: cadence, zone, next run and credits.
	const card = page.locator("[data-slot=confirmation]");
	await expect(card).toContainText(`Create this Schedule? Every day at 7:30 AM · Asia/Kolkata · Next run: ${nextKolkataHalfPastSeven()} · Uses your daily credits.`);
	await expect(card).toContainText(title);
	// Show details lists the prompt the model wrote, under the card.
	await card.getByText("Show details").click();
	const details = card.locator("xpath=..");
	await expect(details).toContainText(prompt);
	await expect(details).toContainText("Edit, pause or delete it later in Settings → Schedules.");
	let list = await jsonOf<{ schedules: unknown[] }>(await page.request.get("/api/schedules"));
	expect(list.schedules).toEqual([]);

	await card.getByRole("button", { name: "Approve" }).click();
	await expect(chat.reply(page)).toContainText("Your Schedule is set up.");
	await expect(chat.reply(page)).toContainText(`Created the Schedule “${title}”`);
	await chat.idle(page);
	list = await jsonOf<{ schedules: unknown[] }>(await page.request.get("/api/schedules"));
	expect(list.schedules).toHaveLength(1);

	await openSchedules(page);
	const row = scheduleRow(page, title);
	await expect(row).toContainText(title);
	await expect(row).toContainText("Active");
	await expect(row).toContainText("Every day at 7:30 AM · Asia/Kolkata");
	await expect(row).toContainText("Never run");

	// Its page has the prompt the model wrote, as it will run.
	await row.getByRole("button", { name: `Open “${title}”` }).click();
	await expect(settingsDialog(page).getByRole("heading", { name: title })).toBeVisible();
	await expect(settingsDialog(page).getByLabel("Prompt")).toHaveValue(prompt);
	await expect(settingsDialog(page).locator('[data-slot="cadence"]')).toContainText("Every day at 7:30 AM · Asia/Kolkata");
});

test("Run now opens an unread chat with the answer, logs the run with its cost, and emails without the answer", async ({ page, fake, person }) => {
	const title = unique("Morning brief ");
	const prompt = `Summarise the weather. ${unique("weather-")}`;
	const reply = unique("Sunny all day, ");
	await createSchedule(page, title, prompt);
	await openSchedules(page);

	const row = await runNow(page, fake, title, prompt, reply);

	// The email says the title, the status and the link, and not the answer.
	let email: SentEmail | undefined;
	await expect
		.poll(async () => (email = (await fake.emails(person.email)).find((each) => each.subject === `“${title}” finished`)), { message: "the run's email" })
		.toBeTruthy();
	if (!email) throw new Error("No email about the run.");
	expect(email.text).toContain(`Schedule: ${title}`);
	expect(email.text).toContain("Status:");
	expect(email.text).toMatch(/\/\?t=[^\s]+/);
	expect(email.text).not.toContain(reply);
	expect(email.html).not.toContain(reply);
	expect(email.text).not.toContain(prompt);

	// Opening the chat shows the answer and clears the dot, also after a reload.
	await row.click();
	await expect(chat.reply(page)).toContainText(reply);
	await expect(row.getByRole("img", { name: "Unread" })).toHaveCount(0);
	const threadUrl = page.url();
	expect(email.text).toContain(`?t=${new URL(threadUrl).searchParams.get("t")}`);
	await page.reload();
	await expect(chat.reply(page)).toContainText(reply);
	await expect(sidebarRow(page, runTitle(title))).toBeVisible();
	await expect(sidebarRow(page, runTitle(title)).getByRole("img", { name: "Unread" })).toHaveCount(0);

	// The schedule's page: the run is done, with how long it took and its credits ($0.005 is 5 credits).
	await openSchedules(page);
	await expect(scheduleRow(page, title).locator('[data-slot="schedule-runs"]')).toContainText(/^Last run .+: Done · 1 run · 5 credits, last 30 days$/);
	await scheduleRow(page, title).getByRole("button", { name: `Open “${title}”` }).click();
	const history = settingsDialog(page).locator('ul[data-slot="schedule-runs"]');
	const run = history.getByRole("button", { name: /^Open the chat of the run/ });
	await expect(run).toHaveCount(1);
	await expect(run).toContainText("Done");
	await expect(run).toContainText(/ · \d+(\.\d+)? (ms|s) · 5 credits$/);
	await expect(settingsDialog(page).locator('[data-slot="schedule-performance"]')).toContainText("Credits5");

	// The run opens its chat, and Settings closes.
	await run.click();
	await expect(settingsDialog(page)).toHaveCount(0);
	await expect(page).toHaveURL(threadUrl);
	await expect(chat.reply(page)).toContainText(reply);
});

test("a schedule pauses, resumes and deletes from Settings, and the chat of its run stays", async ({ page, fake }) => {
	const title = unique("Weekly notes ");
	const prompt = `Write a short poem. ${unique("poem-")}`;
	const reply = unique("Roses are red, ");
	await createSchedule(page, title, prompt);
	await openSchedules(page);

	// Run now on the schedule's page: its history follows the run to Done while the page stays open.
	await fake.chat({ match: prompt, steps: [{ text: reply, cost: 0.005 }] });
	const row = scheduleRow(page, title);
	await row.getByRole("button", { name: `Open “${title}”` }).click();
	await settingsDialog(page).getByRole("button", { name: "Run now" }).click();
	await expect(page.getByText(`Running “${title}”`)).toBeVisible();
	const run = settingsDialog(page).locator('ul[data-slot="schedule-runs"]').getByRole("button", { name: /^Open the chat of the run/ });
	await expect(run).toContainText("Done");
	await expect(run).toContainText("5 credits");
	await settingsDialog(page).getByRole("button", { name: "Schedules" }).click();
	await expect(row.locator('[data-slot="schedule-runs"]')).toContainText(": Done · 1 run · 5 credits");

	await row.getByRole("button", { name: "Pause" }).click();
	await expect(page.getByText(`Paused “${title}”`)).toBeVisible();
	await expect(row).toContainText("Paused");
	await expect(row.getByRole("button", { name: "Resume" })).toBeVisible();

	await row.getByRole("button", { name: "Resume" }).click();
	await expect(page.getByText(`Resumed “${title}”`)).toBeVisible();
	await expect(row).toContainText("Active");
	await expect(row.getByRole("button", { name: "Pause" })).toBeVisible();

	// Delete is on the schedule's page, and asks first.
	await row.getByRole("button", { name: `Open “${title}”` }).click();
	await settingsDialog(page).getByRole("button", { name: "Delete" }).click();
	const confirm = page.getByRole("dialog", { name: `Delete “${title}”?` });
	await expect(confirm).toContainText("The chats its runs opened stay in your list.");
	await confirm.getByRole("button", { name: "Delete" }).click();
	await expect(page.getByText(`Deleted “${title}”`)).toBeVisible();
	await expect(scheduleRow(page, title)).toHaveCount(0);
	await expect(settingsDialog(page).locator('[data-slot="schedules-empty"]')).toBeVisible();

	// The run's chat is still in the sidebar, and opens with its answer.
	await page.goto("/");
	const chatRow = sidebarRow(page, runTitle(title));
	await expect(chatRow).toBeVisible();
	await chatRow.click();
	await expect(chat.reply(page)).toContainText(reply);
	await chat.idle(page);
});
