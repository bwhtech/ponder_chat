import { e2e } from "../env.ts";
import { chat, expect, jsonOf, randomIp, signIn, test, uniqueEmail, type Thread } from "../fixtures.ts";
import { createWorkspace } from "../workspaces.ts";

test("an admin sees the people page", async ({ page, admin }) => {
	await page.goto("/admin/people");
	await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
	await expect(page.getByText(admin.email).first()).toBeVisible();
	await expect(page.getByText("This page is for admins")).toHaveCount(0);
});

test("an admin sets how much Auto may spend, and the next reply asks for it", async ({ page, admin, fake }) => {
	void admin;
	const tier = async () => (await jsonOf<{ autoCostTier: string }>(await page.request.get("/api/admin/settings"))).autoCostTier;
	expect(await tier()).toBe("medium");
	try {
		await page.goto("/admin/settings");
		const select = page.getByRole("dialog").getByLabel("Auto cost level");
		await select.click();
		await page.getByRole("option", { name: "High" }).click();
		await expect(page.getByText("Auto cost level saved")).toBeVisible();
		expect(await tier()).toBe("high");

		await page.goto("/");
		await chat.send(page, "Spend more, tier test");
		await chat.idle(page);
		const [call] = await fake.calls("tier test");
		expect(call.plugins).toContainEqual(expect.objectContaining({ id: "auto-router", cost_tier: "high" }));

		await page.goto("/admin/activity");
		await expect(page.getByText("Changed what Auto may spend").first()).toBeVisible();
		await expect(page.getByText("Medium → High").first()).toBeVisible();
	} finally {
		await page.request.put("/api/admin/settings/auto-cost-tier", { data: { tier: "medium" }, headers: { Origin: e2e.baseUrl } });
	}
});

test("an admin sets the largest chat file and workspace PDF, and each refuses a file over its own limit", async ({ page, admin, playwright }) => {
	void admin;
	const megabyte = 1024 * 1024;
	const headers = { Origin: e2e.baseUrl };
	const csv = (name: string, size: number) => ({ name, mimeType: "text/csv", buffer: Buffer.alloc(size, "a") });
	const pdf = (name: string, size: number) => ({ name, mimeType: "application/pdf", buffer: Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(size - 9, " ")]) });
	try {
		await page.goto("/admin/settings");
		const settings = page.getByRole("dialog");
		await settings.getByLabel("Largest chat file, in MB").fill("1");
		await settings.getByLabel("Largest workspace PDF, in MB").fill("2");
		await settings.getByRole("button", { name: "Save" }).click();
		await expect(page.getByText("Settings saved")).toBeVisible();

		await page.goto("/");
		await page.locator('[data-slot="prompt-input"] input[type="file"]').setInputFiles(csv("ward-rota.csv", megabyte + 1));
		await chat.field(page).fill("Who is on nights?");
		await chat.field(page).press("Enter");
		await expect(page.getByText(`"ward-rota.csv" is larger than 1 MB.`)).toBeVisible();
		expect((await page.request.post("/api/files", { multipart: { file: csv("ward-rota.csv", megabyte) }, headers })).ok()).toBe(true);
		expect(await jsonOf(await page.request.post("/api/files", { multipart: { file: csv("ward-rota.csv", megabyte + 1) }, headers }))).toEqual({
			error: `"ward-rota.csv" is larger than 1 MB.`,
		});
		// Refused before it is read, so the server closes the connection: a request context of its own.
		const unread = await playwright.request.newContext({ baseURL: e2e.baseUrl, storageState: await page.context().storageState() });
		const tooLong = await unread.post("/api/files", { multipart: { file: csv("ward-rota.csv", 2 * megabyte) }, headers });
		expect([tooLong.status(), await jsonOf(tooLong)]).toEqual([413, { error: "That file is larger than 1 MB." }]);
		await unread.dispose();

		const { id, slug } = await createWorkspace(page, `Ward manuals ${admin.id.slice(0, 6)}`);
		await page.goto(`/?w=${slug}`);
		await page
			.locator('[data-slot="document-picker"]')
			.first()
			.setInputFiles(pdf("dialysis-manual.pdf", 2 * megabyte + 1));
		await expect(page.getByText("“dialysis-manual.pdf” is larger than 2 MB.")).toBeVisible();
		const refused = await page.request.post(`/api/workspaces/${id}/documents`, { multipart: { file: pdf("dialysis-manual.pdf", 2 * megabyte + 1) }, headers });
		expect(await jsonOf(refused)).toEqual({ error: "“dialysis-manual.pdf” is larger than 2 MB.", reason: "too-large" });
	} finally {
		await page.request.put("/api/admin/settings/max-file-size", { data: { mb: 10 }, headers });
		await page.request.put("/api/admin/settings/max-document-size", { data: { mb: 10 }, headers });
	}
});

test("with the chat's model on, the model that wrote the reply suggests what to ask next", async ({ page, admin, db }) => {
	try {
		await page.goto("/admin/settings");
		await page.getByRole("dialog").getByLabel("Use the chat's model for suggestions").click();
		await expect(page.getByText("Suggestions use the chat's model")).toBeVisible();

		await page.goto("/");
		await chat.send(page, "Tell me about tides");
		await chat.idle(page);
		await expect(chat.reply(page).getByRole("button", { name: "What are the trade-offs?" })).toBeVisible();
		// Auto answered as Claude Haiku 5.5 (e2e/fake/server.ts).
		await expect
			.poll(async () => (await db<{ model: string }[]>`select model from runs where "user" = ${admin.id} and function_id = 'reply-suggestions'`).map((row) => row.model))
			.toEqual(["anthropic/claude-haiku-5.5"]);
	} finally {
		await page.request.put("/api/admin/settings/suggestions-chat-model", { data: { on: false }, headers: { Origin: e2e.baseUrl } });
	}
});

test("the settings tell an admin where the OpenRouter key comes from, and no part of it", async ({ page, admin }) => {
	void admin;
	const { openRouterKey } = await jsonOf<{ openRouterKey: object }>(await page.request.get("/api/admin/settings"));
	expect(openRouterKey).toEqual({ source: "environment", unreadable: false, updatedAt: null, updatedBy: null });
});

test("a person without the admin role can't open the admin pages", async ({ page, person }) => {
	await page.goto("/admin");
	const settings = page.getByRole("dialog", { name: "Settings" });
	await expect(settings).toBeVisible();
	await expect(page).toHaveURL(/\/\?settings=account$/);
	await expect(settings.getByText(person.email)).toBeVisible();
	for (const tab of ["Overview", "Users", "Tools", "General"]) await expect(settings.getByRole("tab", { name: tab, exact: true })).toHaveCount(0);

	const response = await page.request.get("/api/admin/people");
	expect(response.status()).toBe(403);
});

test("one person can't read another's chat", async ({ page, person, fake, db, browser }) => {
	void person;
	await page.goto("/");
	await chat.send(page, "A private chat");
	await chat.idle(page);
	const id = new URL(page.url()).searchParams.get("t")!;
	// The page goes idle when the stream ends; the reply is saved a moment later.
	await expect.poll(async () => (await jsonOf<Thread>(await page.request.get(`/api/threads/${id}`))).messages.length).toBe(2);

	// Signed out: refused.
	const stranger = await browser.newContext({ baseURL: e2e.baseUrl });
	expect((await stranger.request.get(`/api/threads/${id}`)).status()).toBe(401);
	await stranger.close();

	// Signed in as someone else: an empty chat, as for an id never used, and no reply stream to follow.
	const other = await browser.newContext({ baseURL: e2e.baseUrl, extraHTTPHeaders: { "cf-connecting-ip": randomIp() } });
	await signIn(await other.newPage(), db, fake, uniqueEmail("other person"));
	expect(await (await other.request.get(`/api/threads/${id}`)).json()).toEqual({ messages: [], running: false });
	expect((await other.request.get(`/api/chat/${id}/stream`)).status()).toBe(204);
	await other.close();
});
