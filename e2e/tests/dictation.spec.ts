import { DICTATED } from "../fake/server.ts";
import { chat, expect, test } from "../fixtures.ts";

/** Dictation (web/Dictation.vue), on Chromium's fake microphone, which it allows without asking. */
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

test("what a person dictates goes into the message box, after what they typed, and is charged", async ({ page, person, db }) => {
	await page.goto("/");
	await chat.field(page).fill("Hello.");

	await page.getByRole("button", { name: /^Dictate/ }).click();
	await page.getByRole("button", { name: "Finish recording" }).click();
	await expect(chat.field(page)).toHaveValue(`Hello. ${DICTATED}`);

	const runs = await db`select "user", thread_id from runs where function_id = 'dictation' and "user" = ${person.id}`;
	expect(runs).toHaveLength(1);
});

test("holding the keys records until they are let go, and a press leaves it on for Esc to cancel", async ({ page, person }) => {
	void person;
	await page.goto("/");
	const field = chat.field(page);
	const finish = page.getByRole("button", { name: "Finish recording" });
	await field.fill("Hello.");

	await page.keyboard.down("Control");
	await page.keyboard.down("Shift");
	await page.keyboard.down("Space");
	await expect(finish).toBeVisible();
	await page.waitForTimeout(500); // Long enough to be a hold.
	await page.keyboard.up("Control");
	await page.keyboard.up("Shift");
	await page.keyboard.down("Space"); // The key repeats until it is let go.
	await page.keyboard.up("Space");
	await expect(field).toHaveValue(`Hello. ${DICTATED}`);
	await expect(field).toBeFocused();

	await page.keyboard.press("Control+Shift+Space");
	await expect(finish).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(finish).toBeHidden();
	await expect(field).toHaveValue(`Hello. ${DICTATED}`);
	await expect(field).toBeFocused();
});

test("a microphone the browser refuses leaves the box as it was, and says so", async ({ page, person }) => {
	void person;
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
	});
	await page.goto("/");
	await page.getByRole("button", { name: /^Dictate/ }).click();
	await expect(page.getByText("The microphone could not start.")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Dictate/ })).toBeEnabled();
});
