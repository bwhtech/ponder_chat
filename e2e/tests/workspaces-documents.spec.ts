import type { Locator, Page } from "@playwright/test";
import { DOCUMENT_TYPES } from "../../shared/document-types.ts";
import { AUTO_FAIL, AUTO_FAIL_ERROR, AUTO_NOT_FOUND, AUTO_RETRY_ASK, AUTO_SLOW } from "../../server/rag/fake-rag-max.ts";
import { e2e } from "../env.ts";
import { chat, expect, jsonOf, test } from "../fixtures.ts";
import { textPdf } from "../pdfs.ts";
import { addChats, createWorkspace, documentOf, newPerson, pdfFile, share, uploadReady, workspacePage as ws, type Upload } from "../workspaces.ts";

/**
 * Workspace documents (docs/workspaces-plan.md, "Tests", 7 to 9), which RAG Max reads, searches
 * and answers from: an editor uploads a PDF, it goes from Indexing to Ready, and a question in
 * a chat goes to ask_sources, whose checked answer is the reply, with its citations; a citation
 * opens its page in the side panel. A document's Details in the side panel, for editors only,
 * with a summary first and the log behind Log; a document that fails, then reads on "Try
 * again"; and a document opened in the side viewer.
 *
 * The stand-in for RAG Max (server/rag/fake-rag-max.ts, started by start.ts) reads each PDF by
 * itself in about a second. It fails the first reading of a PDF that holds AUTO_FAIL, keeps one
 * that holds AUTO_SLOW Indexing, and finds no answer to a question that holds AUTO_NOT_FOUND.
 * Its answer to a question is "The answer to "<question>" is on page 2.", citing page 2 of the
 * first ready source.
 */
const documents = ws.sources;
const rows = ws.documentRows;
const row = (page: Page, name: string) => rows(page).filter({ has: page.locator('[data-slot="document-name"]', { hasText: name }) });
const picker = (page: Page) => page.locator('[data-slot="document-picker"]');
const dropState = (page: Page) => ws.about(page).locator('[data-slot="document-drop"]');

/** Opens a document's Details from its row's menu: they take the Sources list's place in the side panel. */
async function openDetails(page: Page, name: string) {
	const menu = row(page, name).getByRole("button", { name: `Actions for “${name}”` });
	await menu.click();
	await page.getByRole("menuitem", { name: "Details" }).click();
	const details = page.getByRole("complementary", { name: `Details of “${name}”` });
	await expect(details).toBeVisible();
	return { details };
}

test("7. an editor uploads PDFs; they go from Indexing to Ready, and a question is answered from them, with its pages", async ({ page, person, fake, db }) => {
	test.setTimeout(120_000);
	const tag = person.id.slice(0, 6);
	const { id, slug } = await createWorkspace(page, `Office handbook ${tag}`);
	// A chat here already: no setup cards, so the workspace's sections have their own empty areas.
	await addChats(db, person.id, id, 1);
	await page.goto(`/?w=${slug}`);
	await expect(page.locator('[data-slot="workspace-chats"] li')).toHaveCount(1);
	// No documents yet: the section is one "Upload files" area.
	await expect(documents(page).getByRole("button", { name: "Upload", exact: true })).toHaveCount(0);
	await expect(rows(page)).toHaveCount(0);

	await test.step("a file of another type, picked from the empty area, shows why", async () => {
		await choose(page, documents(page).getByRole("button", { name: "Upload files" }), { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes") });
		await expect(ws.sourcesPanel(page).locator('[data-upload-status="failed"]')).toContainText("“notes.md” can't be read. Upload a PDF, Word (.docx) or Excel (.xlsx) file.");
		await expect(rows(page)).toHaveCount(0);
	});

	await test.step("a PDF dropped on the workspace's sections goes from Indexing to Ready", async () => {
		await drag(page, "dragenter");
		await expect(dropState(page)).toBeVisible();
		await drag(page, "drop", { name: "leave-policy.pdf", lines: ["Leave policy", `Staff get 27 days of paid leave a year, code LV-${tag}.`] });
		await expect(dropState(page)).toHaveCount(0);
		const leaveRow = row(page, "leave-policy.pdf");
		await expect(leaveRow).toContainText("Indexing…");
		await expect(leaveRow).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
		await expect(leaveRow).not.toContainText("Indexing…");
		await expect(ws.sourcesPanel(page).getByRole("alert")).toHaveCount(0);
		// One document: its row, and no empty area.
		await expect(rows(page)).toHaveCount(1);
		await expect(documents(page).getByRole("button", { name: "Upload files" })).toHaveCount(0);
	});

	const question = `How many days of paid leave do staff get, ${tag}?`;
	await test.step("a question goes to ask_sources: its checked answer is the reply, with the page it cites, and the reply ends there", async () => {
		await fake.chat({ match: question, steps: [{ toolCalls: [{ name: "ask_sources", input: { question } }] }, { text: `The model wrote more, ${tag}.` }] });
		await chat.send(page, question);
		const answer = chat.reply(page).locator('[data-slot="source-answer"]');
		await expect(answer).toContainText(`The answer to "${question}" is on page 2.`);
		await expect(answer).not.toHaveAttribute("data-checking");
		// One line for each document, with a chip for each page it cites.
		await expect(answer.locator('[data-slot="source-document"]')).toHaveText([/^leave-policy\.pdf\s*p\. 2$/]);
		// Hovering a chip shows the quote it stands for.
		await answer.locator('[data-slot="source-citation"]').hover();
		await expect(page.locator('[data-slot="source-citation-card"]')).toContainText("“the exact words of the page”");
		await page.mouse.move(0, 0);
		await chat.idle(page);
		// The answer ended the reply: the model was not called again after it.
		await expect(chat.reply(page)).not.toContainText(`The model wrote more, ${tag}.`);
		const calls = (await fake.calls(question)).filter((call) => call.tools.includes("ask_sources"));
		expect(calls).toHaveLength(1);
		// The model has the documents' names and the source tools, not their text.
		expect(calls[0].system).toContain("<sources>");
		expect(calls[0].system).toContain("leave-policy.pdf");
		expect(calls[0].system).not.toContain(`LV-${tag}`);
		expect(calls[0].tools).toEqual(expect.arrayContaining(["ask_sources", "search_sources", "read_pages", "list_sources"]));
		expect(calls[0].tools).not.toContain("view_page");
	});

	await test.step("a citation opens its page in the side panel, with the quote marked", async () => {
		await chat.reply(page).locator('[data-slot="source-citation"]').click();
		const panel = page.getByRole("complementary", { name: "Page 2 of “leave-policy.pdf”" });
		await expect(panel).toBeVisible();
		const image = panel.getByRole("img", { name: "Page 2 of leave-policy.pdf" });
		await expect(image).toBeVisible();
		await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
		await expect(panel.locator('[data-slot="quote-mark"]')).toHaveCount(1);
		await expect(panel.locator("blockquote")).toHaveText("“the exact words of the page”");
		await page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
	});

	await test.step("a summary the model writes shows the pages it names as chips, which open them", async () => {
		const summary = `Sum up the leave policy, ${tag}.`;
		const documentId = (await documentOf(page, id, "leave-policy.pdf"))!.id;
		const [source] = await db<{ source_id: string }[]>`select source_id from workspace_documents where id = ${documentId}`;
		await fake.chat({
			match: summary,
			steps: [{ toolCalls: [{ name: "read_pages", input: { source_id: source!.source_id, from: 1, to: 2 } }] }, { text: "Staff get 27 days (*leave-policy.pdf*, p. 2)." }],
		});
		await chat.send(page, summary);
		await chat.idle(page);
		const chip = chat.reply(page).locator('[data-slot="source-citation"]');
		await expect(chip).toHaveText(["p. 2"]);
		await chip.click();
		const panel = page.getByRole("complementary", { name: "Page 2 of “leave-policy.pdf”" });
		await expect(panel.getByRole("img", { name: "Page 2 of leave-policy.pdf" })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
	});

	await test.step("a question that the Sources do not answer goes back to the model, which says so", async () => {
		const missing = `What is the parking code, ${AUTO_NOT_FOUND} ${tag}?`;
		await fake.chat({ match: missing, steps: [{ toolCalls: [{ name: "ask_sources", input: { question: missing } }] }, { text: `The Sources do not say, ${tag}.` }] });
		await chat.send(page, missing);
		await expect(chat.reply(page)).toContainText("Not in Sources");
		await expect(chat.reply(page)).toContainText(`The Sources do not say, ${tag}.`);
		await expect(chat.reply(page).locator('[data-slot="source-answer"]')).toHaveCount(0);
		await chat.idle(page);
	});

	await test.step("an ask_sources run that fails with a transient model_error retries on a fresh key and still shows citations", async () => {
		const retried = `Is chewing tobacco allowed at work, ${AUTO_RETRY_ASK} ${tag}?`;
		await fake.chat({ match: retried, steps: [{ toolCalls: [{ name: "ask_sources", input: { question: retried } }] }, { text: `Fallback prose without citations, ${tag}.` }] });
		await chat.send(page, retried);
		const answer = chat.reply(page).locator('[data-slot="source-answer"]');
		await expect(answer).toContainText(`The answer to "${retried}" is on page 2.`);
		await expect(answer.locator('[data-slot="source-document"]')).toHaveText([/^leave-policy\.pdf\s*p\. 2$/]);
		await chat.idle(page);
		await expect(chat.reply(page)).not.toContainText(`Fallback prose without citations, ${tag}.`);
		const calls = (await fake.calls(retried)).filter((call) => call.tools.includes("ask_sources"));
		expect(calls).toHaveLength(1);
	});
});

test("8. an editor sees a document's steps in Details; a person who can only ask sees its status only", async ({ page, person, fake, db, browser }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { id, slug } = await createWorkspace(page, `Dialysis manual ${tag}`);
	const asker = await newPerson(browser, db, fake, "asks only");
	await share(page, id, [{ userId: asker.person.id, access: "ask" }]);

	await test.step("the editor uploads a PDF; its Details show a summary, and its steps behind Log", async () => {
		await page.goto(`/?w=${slug}`);
		await picker(page).setInputFiles({ name: "manual.pdf", mimeType: "application/pdf", buffer: textPdf(["Peritoneal dialysis manual", `Exit site care, ${tag}.`]) });
		const manual = row(page, "manual.pdf");
		await expect(manual).toHaveAttribute("data-status", "ready", { timeout: 60_000 });

		const { details } = await openDetails(page, "manual.pdf");
		// The summary: what the file is, and its status.
		await expect(details.locator('[data-slot="document-facts"]')).toHaveText(/^PDF · 2 pages · [\d.,]+ (bytes|KB|MB)$/);
		await expect(details.locator('[data-slot="document-progress"]')).toHaveText(/^Ready · /);
		const steps = details.locator('[data-slot="document-step"]');
		await expect(steps).toHaveCount(0);

		await details.getByRole("button", { name: "Log" }).click();
		await expect(details.getByRole("button", { name: "Log" })).toHaveAttribute("aria-expanded", "true");
		// Plain steps. Models and costs are the admin's.
		await expect(steps).toHaveText(["Uploaded · PDF, 2 pages", "Ready"]);
		await expect(details).not.toContainText("$");
		await expect(details.getByRole("button", { name: "Try again" })).toHaveCount(0);
		// No text of the document is in the log.
		await expect(details).not.toContainText("Exit site care");
		await details.getByRole("button", { name: "Close" }).click();
		await expect(details).toHaveCount(0);
		await expect(ws.browseSources(page)).toBeVisible();
	});

	await test.step("a person who can only ask sees the name and status, and no Details, upload or delete", async () => {
		await asker.page.goto(`/?w=${slug}`);
		await ws.openSources(asker.page);
		const manual = row(asker.page, "manual.pdf");
		await expect(manual).toHaveAttribute("data-status", "ready");
		// Ready needs no word, and the size is for editors.
		await expect(manual).toHaveText("manual.pdf");
		// Its one button is the name, which opens the file (test 11).
		await expect(ws.sourcesPanel(asker.page).getByRole("button")).toHaveText(["manual.pdf"]);
		await expect(rows(asker.page)).toHaveCount(1);
		// No instructions, and nothing to add them with: no Instructions.
		await expect(asker.page.getByRole("region", { name: "Instructions" })).toHaveCount(0);
		await expect(asker.page.locator('[data-slot="document-picker"], [data-slot="sources-panel-picker"], [data-slot="sources-panel-upload"]')).toHaveCount(0);
		// They can only ask: nothing to add with.
		await expect(asker.page.locator('[data-slot="workspace-add-connector"]')).toHaveCount(0);

		const document = (await documentOf(page, id, "manual.pdf"))!;
		expect((await asker.page.request.get(`/api/workspaces/${id}/documents/${document.id}/log`)).status()).toBe(403);
		expect((await asker.page.request.delete(`/api/workspaces/${id}/documents/${document.id}`, { headers: { Origin: e2e.baseUrl } })).status()).toBe(403);
		const upload = await asker.page.request.post(`/api/workspaces/${id}/documents`, { multipart: { file: pdfFile("more.pdf", "More notes.") }, headers: { Origin: e2e.baseUrl } });
		expect(upload.status()).toBe(403);
		expect((await documentOf(page, id, "manual.pdf"))?.status).toBe("ready");
	});

	await asker.context.close();
});

test("9. a document that fails shows its error, and Try again makes it Ready", async ({ page, person }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { id, slug } = await createWorkspace(page, `Scans ${tag}`);
	await page.goto(`/?w=${slug}`);
	// The stand-in for RAG Max fails the first reading of this PDF, and reads it the second time.
	await picker(page).setInputFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: textPdf(["Scanned forms", `${AUTO_FAIL} ${tag}`]) });

	const scan = row(page, "scan.pdf");
	await expect(scan).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
	await expect(scan.locator('[data-slot="document-status"]')).toContainText("Could not read it");

	const { details } = await openDetails(page, "scan.pdf");
	await test.step("Details say why, in the reader's own words", async () => {
		await expect(details.locator('[data-slot="document-status"]')).toContainText("Could not read it");
		await expect(details.locator('[data-slot="document-cause"]')).toHaveText(AUTO_FAIL_ERROR);
		await details.getByRole("button", { name: "Log" }).click();
		await expect(details.locator('[data-step="failed"]')).toContainText(AUTO_FAIL_ERROR);
	});

	await test.step("Try again in Details reads it again; the row and Details follow it to Ready", async () => {
		await details.getByRole("button", { name: "Try again" }).click();
		await expect(details.locator('[data-slot="document-progress"]')).toHaveText(/^Ready/, { timeout: 60_000 });
		await expect(details.getByRole("button", { name: "Try again" })).toHaveCount(0);
		// The log stays open, with the new reading under the old one.
		await expect(details.locator('[data-step="reindexed"]')).toContainText("An editor asked to try again");
		await expect(details.locator('[data-slot="document-step"]').last()).toContainText("Ready");

		await page.getByRole("button", { name: "Back to Sources" }).click();
		await expect(scan).toHaveAttribute("data-status", "ready");
		await expect(scan.locator('[data-slot="document-status"]')).not.toContainText("Could not read");
	});

	await test.step("an editor deletes it, and the empty Sources come back", async () => {
		await scan.getByRole("button", { name: "Actions for “scan.pdf”" }).click();
		await page.getByRole("menuitem", { name: "Delete" }).click();
		const confirm = page.getByRole("dialog", { name: "Delete this document?" });
		await confirm.getByRole("button", { name: "Delete" }).click();
		await expect(confirm).toHaveCount(0);
		await expect(rows(page)).toHaveCount(0);
		await expect(ws.emptySources(page)).toBeVisible();
		expect(await documentOf(page, id, "scan.pdf")).toBeUndefined();
	});
});

test("9b. while RAG Max reads a PDF, its row and its Details show how far it is and what it does", async ({ page, person }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { slug } = await createWorkspace(page, `Scanned forms ${tag}`);
	await page.goto(`/?w=${slug}`);
	// The stand-in keeps this PDF Indexing, 40% of the way, reading its pages.
	await picker(page).setInputFiles({ name: "forms.pdf", mimeType: "application/pdf", buffer: textPdf(["Ward forms", `${AUTO_SLOW} ${tag}`, "Page three"]) });
	const forms = row(page, "forms.pdf");

	await test.step("the row says Indexing, with the share done", async () => {
		await expect(forms.locator('[data-slot="document-status"]')).toContainText("Indexing… 40%", { timeout: 30_000 });
		await expect(forms).toHaveAttribute("data-status", "reading");
	});

	await test.step("Details show the same, with a bar and what is done now", async () => {
		const { details } = await openDetails(page, "forms.pdf");
		await expect(details.locator('[data-slot="document-progress"]')).toHaveText("Indexing… 40%");
		await expect(details.getByRole("progressbar")).toBeVisible();
		await expect(details.locator('[data-slot="document-stage"]')).toHaveText("Reading pages");
		await expect(details.locator('[data-slot="document-facts"]')).toContainText("PDF · 3 pages · ");
		await page.keyboard.press("Escape");
		await expect(details).toHaveCount(0);
		await expect(ws.browseSources(page)).toBeVisible();
	});
});

/** Each polling scenario gets its own workspace so the quiet periods can run in parallel. */
async function indexingDocument(page: Page, tag: string) {
	const { id, slug } = await createWorkspace(page, `Polls ${tag}`);
	const documentId = await uploadReady(page, id, pdfFile("notes.pdf", "Notes."));
	// The page loads the workspace by its slug, then polls it by its id.
	const workspacePaths = [`/api/workspaces/${slug}`, `/api/workspaces/${id}`];
	const logPath = `/api/workspaces/${id}/documents/${documentId}/log`;

	// The document stays Indexing for the page, so it keeps polling, and each workspace answer takes a moment.
	await page.route(
		(url) => workspacePaths.includes(url.pathname),
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const response = await route.fetch();
			const body = await jsonOf<{ workspace: { documents: { status: string }[] } }>(response);
			for (const document of body.workspace.documents) document.status = "reading";
			await new Promise((resolve) => setTimeout(resolve, 1500));
			await route.fulfill({ response, json: body });
		},
	);
	await page.route(
		(url) => url.pathname === logPath,
		async (route) => {
			const response = await route.fetch();
			if (!response.ok()) return route.fulfill({ response });
			const body = await jsonOf<{ document: { status: string } }>(response);
			body.document.status = "reading";
			await route.fulfill({ response, json: body });
		},
	);
	const sent = { workspace: 0, log: 0 };
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		if (request.method() === "GET" && workspacePaths.includes(path)) sent.workspace++;
		if (path === logPath) sent.log++;
	});
	/** Nothing more is asked for in the next few seconds, longer than any wait between polls here. */
	const quiet = async (kind: keyof typeof sent, ms: number) => {
		const before = sent[kind];
		await page.waitForTimeout(ms);
		expect(sent[kind], `${kind} requests after it should stop`).toBe(before);
	};
	const notes = row(page, "notes.pdf");
	await page.goto(`/?w=${id}`);
	await ws.openSources(page);
	await expect(notes).toHaveAttribute("data-status", "reading");

	return { id, documentId, logPath, sent, quiet };
}

test("10. closing Details stops polling the document log", async ({ page, person }) => {
	const { sent, quiet } = await indexingDocument(page, person.id.slice(0, 6));
	const { details } = await openDetails(page, "notes.pdf");
	await expect.poll(() => sent.log, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
	await details.getByRole("button", { name: "Close" }).click();
	await expect(details).toHaveCount(0);
	await quiet("log", 5000);
});

test("10. leaving a workspace during a poll stops further polls", async ({ page, person }) => {
	const { sent, quiet } = await indexingDocument(page, person.id.slice(0, 6));
	const asked = sent.workspace;
	await expect.poll(() => sent.workspace, { timeout: 15_000 }).toBeGreaterThan(asked);
	// The poll's answer is still on its way.
	await page.getByRole("button", { name: "New chat" }).first().click();
	await expect(page).not.toHaveURL(/[?&]w=/);
	// Longer than the longest wait between polls (10 s).
	await quiet("workspace", 12_000);
});

test("10. deleting a document stops polling its log", async ({ page, person }) => {
	const { id, documentId, logPath, sent, quiet } = await indexingDocument(page, person.id.slice(0, 6));
	const { details } = await openDetails(page, "notes.pdf");
	await expect.poll(() => sent.log, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
	await expect(details.locator('[data-slot="document-progress"]')).toHaveText("Indexing…");
	const gone = page.waitForResponse((response) => new URL(response.url()).pathname === logPath && response.status() === 404, { timeout: 10_000 });
	expect((await page.request.delete(`/api/workspaces/${id}/documents/${documentId}`, { headers: { Origin: e2e.baseUrl } })).ok()).toBe(true);
	await gone;
	await quiet("log", 5000);
});

test("10c. a person removed while a document is Indexing: the next read of the workspace says it is gone, and closes its Details", async ({ page, person, fake, db, browser }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const name = `Removed while read ${tag}`;
	const { id, slug } = await createWorkspace(page, name);
	await uploadReady(page, id, pdfFile("notes.pdf", "Notes."));
	const editor = await newPerson(browser, db, fake, "removed editor");
	await share(page, id, [{ userId: editor.person.id, access: "edit" }]);
	// For the editor, the document stays Indexing, so the page keeps reading the workspace.
	await editor.page.route(
		(url) => [`/api/workspaces/${slug}`, `/api/workspaces/${id}`].includes(url.pathname),
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const response = await route.fetch();
			if (!response.ok()) return route.fulfill({ response });
			const body = await jsonOf<{ workspace: { documents: { status: string }[] } }>(response);
			for (const document of body.workspace.documents) document.status = "reading";
			await route.fulfill({ response, json: body });
		},
	);
	// Its Details say so too: they would otherwise tell the page it is Ready.
	await editor.page.route(
		(url) => url.pathname.startsWith(`/api/workspaces/${id}/documents/`) && url.pathname.endsWith("/log"),
		async (route) => {
			const response = await route.fetch();
			if (!response.ok()) return route.fulfill({ response });
			const body = await jsonOf<{ document: { status: string } }>(response);
			body.document.status = "reading";
			await route.fulfill({ response, json: body });
		},
	);
	await editor.page.goto(`/?w=${slug}`);
	await ws.openSources(editor.page);
	await expect(row(editor.page, "notes.pdf")).toHaveAttribute("data-status", "reading");
	const { details } = await openDetails(editor.page, "notes.pdf");

	const refusals: number[] = [];
	editor.page.on("response", (response) => new URL(response.url()).pathname === `/api/workspaces/${id}` && response.status() >= 400 && refusals.push(response.status()));
	expect((await page.request.delete(`/api/workspaces/${id}/members/${editor.person.id}`, { headers: { Origin: e2e.baseUrl } })).ok()).toBe(true);
	// The next poll, at most a few seconds on.
	await expect.poll(() => refusals.length, { timeout: 15_000 }).toBeGreaterThan(0);
	await expect(editor.page.getByText("No workspace here")).toBeVisible();
	await expect(row(editor.page, "notes.pdf")).toHaveCount(0);
	await expect(details).toHaveCount(0);
	await expect(editor.page.locator('[data-slot="workspace-rows"]').getByRole("button", { name, exact: true })).toHaveCount(0);
	await editor.context.close();
});

test("10b. Details closed while Try again is on its way do not read the log again, and an older log never undoes Ready", async ({ page, person }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { id } = await createWorkspace(page, `Races ${tag}`);
	const documentId = await uploadReady(page, id, pdfFile("notes.pdf", "Notes."));
	const logPath = `/api/workspaces/${id}/documents/${documentId}/log`;
	const retryPath = `/api/workspaces/${id}/documents/${documentId}/retry`;
	const notes = row(page, "notes.pdf");

	// What the page is told about the document, whatever the server says: set by each step.
	const told: { status: string; error: string | null } = { status: "failed", error: "upstream exploded" };
	let holdLog: Promise<void> | null = null;
	let logHeld = false;
	await page.route(
		(url) => url.pathname === `/api/workspaces/${id}`,
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const response = await route.fetch();
			const body = await jsonOf<{ workspace: { documents: { status: string; error: string | null }[] } }>(response);
			for (const document of body.workspace.documents) Object.assign(document, told);
			await route.fulfill({ response, json: body });
		},
	);
	await page.route(
		(url) => url.pathname === logPath,
		async (route) => {
			const said = { ...told };
			const wait = holdLog;
			holdLog = null;
			if (wait) logHeld = true;
			const response = await route.fetch();
			const body = await jsonOf<{ document: { status: string; error: string | null } }>(response);
			Object.assign(body.document, said);
			await wait;
			await route.fulfill({ response, json: body });
		},
	);
	let logs = 0;
	page.on("request", (request) => new URL(request.url()).pathname === logPath && logs++);

	await page.goto(`/?w=${id}`);
	await ws.openSources(page);
	await expect(notes).toHaveAttribute("data-status", "failed");

	await test.step("Try again, then Details close before its answer: no more reads of the log", async () => {
		let answerRetry = () => {};
		const retryAnswered = new Promise<void>((resolve) => (answerRetry = resolve));
		await page.route(
			(url) => url.pathname === retryPath,
			async (route) => {
				await retryAnswered;
				const document = (await jsonOf<{ document: Record<string, unknown> }>(await route.fetch({ method: "GET", url: new URL(logPath, page.url()).href }))).document;
				await route.fulfill({ json: { document: { ...document, status: "reading", error: null } } });
			},
		);
		const { details } = await openDetails(page, "notes.pdf");
		// The reason, then the server's own words under it.
		await expect(details.locator('[data-slot="document-status"]')).toHaveText(/^Could not read it\s*upstream exploded$/);
		await details.getByRole("button", { name: "Try again" }).click();
		await details.getByRole("button", { name: "Close" }).click();
		await expect(details).toHaveCount(0);
		const before = logs;
		answerRetry();
		await ws.openSources(page);
		await expect(notes).toHaveAttribute("data-status", "reading");
		await page.waitForTimeout(5000);
		expect(logs, "log reads after Details closed").toBe(before);
		await page.unroute((url) => url.pathname === retryPath);
	});

	await test.step("a log read on its way when the page sees Ready does not turn it back to Indexing", async () => {
		Object.assign(told, { status: "reading", error: null });
		const { details } = await openDetails(page, "notes.pdf");
		const progress = details.locator('[data-slot="document-progress"]');
		await expect(progress).toHaveText("Indexing…");
		// The next log read waits, still saying Indexing, while the page's own poll says Ready.
		let releaseLog = () => {};
		holdLog = new Promise<void>((resolve) => (releaseLog = resolve));
		await expect.poll(() => logHeld, { timeout: 10_000 }).toBe(true);
		told.status = "ready";
		// Details have the list's place in the panel: the page's own count says what its poll said.
		const indexing = documents(page).locator('[data-slot="sources-reading-count"]');
		await expect(indexing).toHaveCount(0, { timeout: 15_000 });
		await expect(progress).toHaveText(/^Ready/, { timeout: 10_000 });
		releaseLog();
		// Not even for a moment: the next poll would put Ready back, so look often.
		for (let elapsed = 0; elapsed < 3000; elapsed += 100) {
			expect(await indexing.count(), "documents still indexing after the older log came").toBe(0);
			expect(await progress.textContent(), "Details after the older log came").toMatch(/^\s*Ready/);
			await page.waitForTimeout(100);
		}
	});
});

test("11. a person who can only ask opens a document in the side viewer; a person outside the workspace can't get the file", async ({ page, person, fake, db, browser }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { id, slug } = await createWorkspace(page, `Ward reports ${tag}`);
	const pdfId = await uploadReady(page, id, { name: "report.pdf", mimeType: "application/pdf", buffer: textPdf(["Ward report", `Beds and staff, ${tag}`]) });
	const docxId = await uploadReady(page, id, {
		name: "agreement.docx",
		mimeType: DOCUMENT_TYPES.docx,
		buffer: Buffer.from(`PK\x03\x04/Type /Page /Type /Page agreement ${tag}`),
	});
	const xlsxId = await uploadReady(page, id, {
		name: "rates.xlsx",
		mimeType: DOCUMENT_TYPES.xlsx,
		buffer: Buffer.from(`PK\x03\x04 rates ${tag}`),
	});
	const asker = await newPerson(browser, db, fake, "opens documents");
	await share(page, id, [{ userId: asker.person.id, access: "ask" }]);
	await asker.page.goto(`/?w=${slug}`);
	const panel = asker.page.locator('[data-slot="side-panel"]');

	await test.step("a PDF opens as its drawn pages", async () => {
		await ws.openSources(asker.page);
		await row(asker.page, "report.pdf").getByRole("button", { name: "report.pdf" }).click();
		await expect(panel.getByRole("heading", { name: "report.pdf" })).toBeVisible();
		const first = panel.getByRole("img", { name: "Page 1 of 2" });
		await expect(first.locator("canvas")).toBeVisible();
		// Drawn: its loading skeleton is gone.
		await expect(first.locator(".fui-skeleton")).toHaveCount(0);
		await asker.page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
	});

	await test.step("on a phone the viewer covers the page: focus moves into it, the page behind takes none, and comes back on close", async () => {
		await asker.page.setViewportSize({ width: 390, height: 844 });
		await ws.openSources(asker.page);
		await row(asker.page, "report.pdf").getByRole("button", { name: "report.pdf" }).click();
		await expect(panel.getByRole("img", { name: "Page 1 of 2" })).toBeVisible();
		await expect(panel).toBeFocused();
		await expect(asker.page.locator('[data-slot="chat-column"]')).toHaveAttribute("inert", "");
		for (let tab = 0; tab < 4; tab++) {
			await asker.page.keyboard.press("Tab");
			// Past its last control focus leaves the page (the body), never for a control behind it.
			expect(
				await asker.page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest('[data-slot="side-panel"]'))),
				"no control behind the viewer takes focus",
			).toBe(true);
		}
		await asker.page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
		await expect(asker.page.locator('[data-slot="chat-column"]')).not.toHaveAttribute("inert");
		await expect(ws.browseSources(asker.page)).toBeFocused();
		await asker.page.setViewportSize({ width: 1280, height: 720 });
	});

	await test.step("a Word or Excel document opens as its rendered pages in the side panel", async () => {
		await ws.openSources(asker.page);
		await row(asker.page, "agreement.docx").getByRole("button", { name: "agreement.docx" }).click();
		await expect(panel.getByRole("heading", { name: "agreement.docx" })).toBeVisible();
		await expect(panel).toContainText("2 pages");
		await expect(panel.locator('a[download="agreement.docx"]')).toBeVisible();
		const firstPage = panel.getByRole("img", { name: "Page 1 of agreement.docx" });
		await expect(firstPage).toBeVisible();
		await expect.poll(() => firstPage.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
		await expect(panel.locator('[data-slot="document-page-label"]').first()).toHaveText("Page 1 of 2");
		await asker.page.getByRole("button", { name: "Back to Sources" }).click();

		await row(asker.page, "rates.xlsx").getByRole("button", { name: "rates.xlsx" }).click();
		await expect(panel.getByRole("heading", { name: "rates.xlsx" })).toBeVisible();
		await expect(panel).toContainText("1 page");
		await expect(panel.locator('a[download="rates.xlsx"]')).toBeVisible();
		const sheetPage = panel.getByRole("img", { name: "Page 1 of rates.xlsx" });
		await expect(sheetPage).toBeVisible();
		await expect.poll(() => sheetPage.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
		await asker.page.keyboard.press("Escape");
		await expect(panel).toHaveCount(0);
	});

	await test.step("a person outside the workspace gets 404 for the file and rendered pages", async () => {
		const outsider = await newPerson(browser, db, fake, "not a member");
		expect((await outsider.page.request.get(`/api/workspaces/${id}/documents/${pdfId}/file`)).status()).toBe(404);
		expect((await outsider.page.request.get(`/api/workspaces/${id}/documents/${docxId}/pages/1/image`)).status()).toBe(404);
		expect((await outsider.page.request.get(`/api/workspaces/${id}/documents/${xlsxId}/pages/1/image`)).status()).toBe(404);
		await outsider.context.close();
	});

	await test.step("an editor opens the document, goes back to Sources and deletes it there", async () => {
		await page.goto(`/?w=${slug}`);
		const ownerPanel = page.locator('[data-slot="side-panel"]');
		await ws.openSources(page);
		const report = row(page, "report.pdf");
		await report.getByRole("button", { name: "report.pdf", exact: true }).click();
		await expect(ownerPanel.getByRole("heading", { name: "report.pdf" })).toBeVisible();
		await page.getByRole("button", { name: "Back to Sources" }).click();
		await report.getByRole("button", { name: "Actions for “report.pdf”" }).click();
		await page.getByRole("menuitem", { name: "Delete" }).click();
		const confirm = page.getByRole("dialog", { name: "Delete this document?" });
		await confirm.getByRole("button", { name: "Delete" }).click();
		await expect(confirm).toHaveCount(0);
		await expect(report).toHaveCount(0);
	});

	await asker.context.close();
});

/** Clicks a button that opens the file picker, and picks the file. */
async function choose(page: Page, button: Locator, file: Upload) {
	const chooser = page.waitForEvent("filechooser");
	await button.click();
	await (await chooser).setFiles(file);
}

/** Drags a PDF over the documents list (dragenter), or drops it there. Each line is a page. */
async function drag(page: Page, type: "dragenter" | "drop", file = { name: "notes.pdf", lines: ["Notes."] }) {
	const pdf = textPdf(file.lines).toString("latin1");
	await documents(page).evaluate(
		(section, { type, name, pdf }) => {
			const data = new DataTransfer();
			data.items.add(new File([pdf], name, { type: "application/pdf" }));
			const events = type === "drop" ? ["dragover", "drop"] : ["dragenter", "dragover"];
			for (const name of events) section.dispatchEvent(new DragEvent(name, { dataTransfer: data, bubbles: true, cancelable: true }));
		},
		{ type, name: file.name, pdf },
	);
}

test("the Sources side panel lists every source with search, and multi-file upload opens it with Uploading and Pending states", async ({ page, person }) => {
	test.setTimeout(90_000);
	const tag = person.id.slice(0, 6);
	const { id, slug } = await createWorkspace(page, `Audit pack ${tag}`);
	for (const name of ["01-summary.pdf", "02-controls.pdf", "03-taxes.pdf", "04-treasury.pdf", "05-vendor-review.pdf", "06-payroll.pdf"]) {
		await uploadReady(page, id, pdfFile(name, `# ${name}\n\nNotes for ${name}`));
	}
	await page.goto(`/?w=${slug}`);

	// The page names the first three, and says how many more there are, which opens them all in the panel.
	await expect(rows(page)).toHaveCount(0);
	await expect(documents(page).locator('[data-slot="document-list"] [data-slot="document-name"]')).toHaveCount(3);
	const browse = documents(page).getByRole("button", { name: "+3 more" });
	await expect(browse).toBeVisible();
	await browse.click();

	const panel = page.locator('[data-slot="side-panel"]');
	await expect(panel.locator('[data-slot="sources-panel-list"] [data-slot="workspace-document"]')).toHaveCount(6);

	// Search narrows the side panel list and opening a file provides Back to Sources.
	await panel.locator('[data-slot="sources-search"]').fill("vendor");
	await expect(panel.locator('[data-slot="sources-panel-list"] [data-slot="workspace-document"]')).toHaveCount(1);
	await panel.locator('[data-slot="sources-panel-list"] [data-slot="document-name"]').first().click();
	await expect(panel.getByRole("heading", { name: "05-vendor-review.pdf" })).toBeVisible();
	await panel.locator('[data-slot="panel-back"]').click();
	await expect(panel.locator('[data-slot="sources-panel"]')).toBeVisible();
	await panel.getByRole("button", { name: "Close" }).click();
	await expect(panel).toHaveCount(0);

	// Hold the first upload so Uploading and Pending rows are both observable in the Sources side panel.
	let releaseFirst = () => {};
	const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
	let seen = 0;
	await page.route(`/api/workspaces/${id}/documents`, async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		seen++;
		if (seen === 1) await firstHeld;
		await route.continue();
	});

	await ws.openSources(page);
	await panel
		.locator('[data-slot="sources-panel-picker"]')
		.setInputFiles([pdfFile("07-batch-one.pdf", "Batch one"), pdfFile("08-batch-two.pdf", "Batch two"), pdfFile("09-batch-three.pdf", "Batch three")]);

	await expect(panel.locator('[data-slot="sources-panel"]')).toBeVisible();
	await expect(panel.locator('[data-slot="upload-queue-item"][data-upload-status="uploading"]')).toContainText("07-batch-one.pdf");
	await expect(panel.locator('[data-slot="upload-queue-item"][data-upload-status="pending"]')).toHaveCount(2);
	releaseFirst();
	await expect(panel.locator('[data-slot="upload-queue-item"]')).toHaveCount(0, { timeout: 30_000 });
	await expect(panel.locator('[data-slot="sources-panel-list"] [data-slot="workspace-document"]')).toHaveCount(9);
});

test("several sources are selected and deleted at once, and Escape leaves selecting before it closes the panel", async ({ page, person }) => {
	test.setTimeout(60_000);
	const { id, slug } = await createWorkspace(page, `Policies ${person.id.slice(0, 6)}`);
	await Promise.all(["leave.pdf", "travel.pdf", "expenses.pdf"].map((name) => uploadReady(page, id, pdfFile(name, `Notes for ${name}`))));
	await page.goto(`/?w=${slug}`);
	await ws.openSources(page);
	const panel = page.locator('[data-slot="side-panel"]');

	await panel.getByRole("button", { name: "Select", exact: true }).click();
	await panel.getByRole("checkbox", { name: "leave.pdf" }).click();
	await page.keyboard.press("Escape");
	await expect(panel.getByRole("checkbox")).toHaveCount(0);

	await panel.getByRole("button", { name: "Select", exact: true }).click();
	await panel.getByRole("checkbox", { name: "leave.pdf" }).click();
	await panel.getByRole("checkbox", { name: "travel.pdf" }).click();
	await panel.getByRole("button", { name: "Delete", exact: true }).click();
	const confirm = page.getByRole("dialog", { name: "Delete 2 documents?" });
	await confirm.getByRole("button", { name: "Delete" }).click();
	await expect(confirm).toHaveCount(0);
	await expect(panel.locator('[data-slot="workspace-document"]')).toHaveCount(1);
	await page.reload();
	await expect(documents(page).getByRole("button", { name: "View sources" })).toBeVisible();
});
