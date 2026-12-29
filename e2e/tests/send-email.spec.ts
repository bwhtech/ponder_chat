import { randomBytes } from "node:crypto";
import { chat, expect, jsonOf, test } from "../fixtures.ts";

/**
 * Chat `send_email` tool end-to-end: uploads a PDF, asks the model to email it, verifies
 * the approval card shows recipient, subject and filename visibly by default, approves and
 * confirms the fake Cloudflare API receives the email + base64 PDF attachment. Also covers
 * Deny, the admin Tools page, and its switch, which Settings → Email has too.
 *
 * The switch is one for the whole server, which every test shares. So these tests run one
 * at a time, each one that turns it off turns it back on, and no other file changes it.
 */
test.describe.configure({ mode: "serial" });

const unique = (prefix: string) => `${prefix}${randomBytes(3).toString("hex")}`;

test.beforeEach(async ({ person, page }) => {
	void person;
	await page.goto("/");
});

test("approving send_email delivers the email and PDF attachment to the person's own address", async ({ page, fake, person }) => {
	const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
	const uploaded = page.waitForResponse((response) => response.url().endsWith("/api/files") && response.request().method() === "POST");
	await page.locator('[data-slot="prompt-input"] input[type="file"]').setInputFiles({
		name: "Quarterly Report.pdf",
		mimeType: "application/pdf",
		buffer: pdfBytes,
	});
	await chat.send(page, "Here is the quarterly report.");
	const stored = await jsonOf<{ id: string; url: string }>(await uploaded);
	await chat.idle(page);

	const ask = unique("email-send-");
	const subject = `Quarterly Report ${unique("")}`;
	const body = "Here is the quarterly summary you asked for.";
	await fake.chat({
		match: ask,
		steps: [{ toolCalls: [{ name: "send_email", input: { subject, body, fileIds: [stored.id] } }] }, { text: "I have emailed the report to you." }],
	});

	await chat.send(page, `Please email me this report ${ask}`);

	const card = page.locator('[data-slot="confirmation"]');
	await expect(card).toContainText(`Send email “${subject}”?`);
	await expect(card.locator('[data-slot="email-to"]')).toHaveText(`To ${person.email}`);
	await expect(card.locator('[data-slot="email-attachments"]')).toContainText("Attachment: Quarterly Report.pdf");

	await card.getByRole("button", { name: "Show message" }).click();
	await expect(card.locator('[data-slot="email-body"]')).toContainText(body);

	await card.getByRole("button", { name: "Approve" }).click();
	await expect(chat.reply(page)).toContainText("I have emailed the report to you.");
	await expect(chat.reply(page)).toContainText(`Sent email “${subject}”`);
	await chat.idle(page);

	const emails = await fake.emails(person.email);
	const delivered = emails.find((email) => email.subject === subject);
	expect(delivered).toBeDefined();
	expect(delivered!.to).toBe(person.email);
	expect(delivered!.text).toContain(body);
	expect(delivered!.attachments).toHaveLength(1);
	expect(delivered!.attachments![0]!.filename).toBe("Quarterly Report.pdf");
	expect(delivered!.attachments![0]!.type).toBe("application/pdf");
	expect(Buffer.from(delivered!.attachments![0]!.content, "base64").equals(pdfBytes)).toBe(true);
});

test("denying send_email sends nothing and marks the step denied", async ({ page, fake, person }) => {
	const ask = unique("email-deny-");
	const subject = `Draft note ${unique("")}`;
	await fake.chat({
		match: ask,
		steps: [{ toolCalls: [{ name: "send_email", input: { subject, body: "Never send this." } }] }, { text: "Okay, I did not send the email." }],
	});

	await chat.send(page, `Send me a note ${ask}`);
	const card = page.locator('[data-slot="confirmation"]');
	await expect(card).toContainText(`Send email “${subject}”?`);
	await card.getByRole("button", { name: "Deny" }).click();

	await expect(chat.reply(page)).toContainText("Okay, I did not send the email.");
	await expect(chat.reply(page)).toContainText(`Did not send email “${subject}”`);
	await chat.idle(page);

	const emails = await fake.emails(person.email);
	expect(emails.some((email) => email.subject === subject)).toBe(false);
});

test("turning off Send emails from chat hides send_email from replies", async ({ page, admin, fake }) => {
	void admin;
	await page.goto("/admin/settings");
	await page.getByRole("dialog").getByRole("tab", { name: "Email" }).click();
	const toggle = page.getByRole("switch", { name: "Send emails from chat" });
	await expect(toggle).toBeChecked();

	try {
		await toggle.click();
		await expect(toggle).not.toBeChecked();

		// The Tools page has the same switch.
		await page.goto("/admin/tools");
		await expect(page.getByRole("switch", { name: "Send email on for everyone" })).not.toBeChecked();

		const ask = unique("email-disabled-");
		await fake.chat({ match: ask, steps: [{ text: "Email is disabled." }] });
		await page.goto("/");
		await chat.send(page, `Try emailing me ${ask}`);
		await expect(chat.reply(page)).toContainText("Email is disabled.");
		await chat.idle(page);

		const calls = await fake.calls(ask);
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.at(-1)!.tools).not.toContain("send_email");
	} finally {
		await page.request.put("/api/admin/tools/send_email", { data: { enabled: true } });
	}
});

test("Admin → Tools lists the built-in tools, and its Send email switch is the one in Settings and decides what replies have", async ({ page, admin, fake }) => {
	void admin;
	const onTools = page.getByRole("switch", { name: "Send email on for everyone" });
	const inSettings = page.getByRole("switch", { name: "Send emails from chat" });
	/** The tools the model gets for a new message. */
	const toolsOfReply = async () => {
		const ask = unique("email-switch-");
		await fake.chat({ match: ask, steps: [{ text: "Noted." }] });
		await page.goto("/");
		await chat.send(page, `Remember this ${ask}`);
		await expect(chat.reply(page)).toContainText("Noted.");
		await chat.idle(page);
		return (await fake.calls(ask)).at(-1)!.tools;
	};

	try {
		await page.goto("/admin/tools");
		for (const label of ["Web search", "Read web pages", "Offer a web search", "Artifacts", "List Schedules", "Create Schedules", "Send email"]) {
			await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
			await expect(page.getByRole("switch", { name: `${label} on for everyone`, exact: true })).toBeChecked();
		}

		await onTools.click();
		await expect(page.getByText("Send email is off")).toBeVisible();
		await expect(onTools).not.toBeChecked();
		const without = await toolsOfReply();
		expect(without).not.toContain("send_email");
		// Only that one: the others stay.
		expect(without).toContain("write_artifact");

		await page.goto("/admin/settings");
		await page.getByRole("dialog").getByRole("tab", { name: "Email" }).click();
		await expect(inSettings).not.toBeChecked();
		const saved = page.waitForResponse((response) => response.url().endsWith("/api/admin/tools/send_email") && response.request().method() === "PUT");
		await inSettings.click();
		expect((await saved).ok()).toBe(true);
		await expect(inSettings).toBeChecked();

		await page.goto("/admin/tools");
		await expect(onTools).toBeChecked();
		expect(await toolsOfReply()).toContain("send_email");
	} finally {
		await page.request.put("/api/admin/tools/send_email", { data: { enabled: true } });
	}
});
