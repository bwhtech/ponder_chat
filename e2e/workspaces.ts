import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import type postgres from "postgres";
import { e2e } from "./env.ts";
import { textPdf } from "./pdfs.ts";
import { expect, jsonOf, randomIp, signIn, uniqueEmail, type Fake, type Person } from "./fixtures.ts";

/**
 * What the workspace tests share (workspaces.spec.ts, workspaces-documents.spec.ts,
 * exfiltration.spec.ts and others): another person in a browser of their own, a workspace with
 * documents made through the API, for tests about what happens after, and the workspace page.
 */
export type Other = { page: Page; person: Person; context: BrowserContext };
export type Upload = { name: string; mimeType: string; buffer: Buffer };
type DocumentStatus = { id: string; name: string; status: "reading" | "ready" | "failed"; error: string | null };

/** Another person, signed in in a browser of their own. */
export async function newPerson(browser: Browser, db: postgres.Sql, fake: Fake, title: string): Promise<Other> {
	const context = await browser.newContext({ baseURL: e2e.baseUrl, extraHTTPHeaders: { "cf-connecting-ip": randomIp() } });
	const page = await context.newPage();
	const person = await signIn(page, db, fake, uniqueEmail(title));
	return { page, person, context };
}

/** A private workspace of the page's person: its id, for the API, and its slug, for the page's address (`/?w=<slug>`). */
export async function createWorkspace(page: Page, name: string, instructions = "") {
	const response = await page.request.post("/api/workspaces", { data: { name, instructions } });
	expect(response.status(), await response.text()).toBe(201);
	return (await jsonOf<{ workspace: { id: string; slug: string } }>(response)).workspace;
}

/** Adds each person to the workspace, with their role, as Share does: one at a time. */
export async function share(page: Page, workspaceId: string, members: { userId: string; access: "ask" | "edit" }[]) {
	for (const member of members) {
		const response = await page.request.put(`/api/workspaces/${workspaceId}/members/${member.userId}`, { data: { access: member.access } });
		expect(response.ok(), await response.text()).toBe(true);
	}
}

/** Opens the workspace to everyone in the organisation: the page's person must be an admin. */
export async function openToEveryone(page: Page, workspaceId: string) {
	const response = await page.request.put(`/api/workspaces/${workspaceId}/access`, { data: { orgAccess: "ask" } });
	expect(response.ok(), await response.text()).toBe(true);
}

/** Uploads a document through the API, and waits until it is Ready. Its id. */
export async function uploadReady(page: Page, workspaceId: string, file: Upload) {
	const response = await page.request.post(`/api/workspaces/${workspaceId}/documents`, { multipart: { file }, headers: { Origin: e2e.baseUrl } });
	expect(response.status(), await response.text()).toBe(201);
	const { document } = await jsonOf<{ document: DocumentStatus }>(response);
	await expect.poll(async () => (await documentOf(page, workspaceId, document.id))?.status, { timeout: 30_000 }).toBe("ready");
	return document.id;
}

/** The document as the workspace lists it, for the page's person, by its id or its name. */
export async function documentOf(page: Page, workspaceId: string, idOrName: string) {
	const { workspace } = await jsonOf<{ workspace: { documents: DocumentStatus[] } }>(await page.request.get(`/api/workspaces/${workspaceId}`));
	return workspace.documents.find((document) => document.id === idOrName || document.name === idOrName);
}

/** A PDF with each line of `text` on a page of its own: workspaces take PDFs only (RAG Max reads them). Headings lose their "#". */
export function pdfFile(name: string, text: string): Upload {
	const lines = text
		.split("\n")
		.map((line) => line.replace(/^#+\s*/, "").trim())
		.filter(Boolean);
	return { name, mimeType: "application/pdf", buffer: textPdf(lines) };
}

/**
 * `count` chats of the person in a workspace, as rows, newest first: a page that needs many
 * chats to scroll gets them without asking each one. Their ids, newest first.
 */
export async function addChats(db: postgres.Sql, ownerId: string, workspaceId: string, count: number) {
	const ids: string[] = [];
	for (let index = 0; index < count; index++) {
		const id = `chat-${workspaceId.slice(0, 8)}-${index}`;
		const messages = [{ id: `${id}-1`, role: "user", parts: [{ type: "text", text: `Question ${index + 1}` }] }];
		await db`insert into threads (id, owner, title, workspace_id, messages, updated_at)
			values (${id}, ${ownerId}, ${`Question ${index + 1}`}, ${workspaceId}, ${db.json(messages)}, now() - make_interval(hours => ${index}))`;
		ids.push(id);
	}
	return ids;
}

/** A skill that is on, which anyone can ask for with $name. The page's person must be an admin. */
export async function createSkill(page: Page, name: string, description: string, body: string) {
	const response = await page.request.post("/api/admin/skills", { data: { name, description, body, enabled: true, automatic: false }, headers: { origin: e2e.baseUrl } });
	expect(response.ok(), await response.text()).toBe(true);
}

const view = (page: Page) => page.locator('[data-slot="workspace-view"]');
/** A section of the workspace page, by its heading. Scoped to the page, so the side panel's own lists don't match. */
const section = (name: string) => (page: Page) => view(page).getByRole("region", { name, exact: true });
const chats = section("Your chats");
const instructions = section("Instructions");
const sources = section("Sources");
const sourcesPanel = (page: Page) => page.locator('[data-slot="sources-panel"]');
const browseSources = (page: Page) => sources(page).getByRole("button", { name: /^View (all )?\d+ sources?/ });
/** Who has access, in the header: their avatars, and a + for a person who can share. Its name says how many. */
const people = (page: Page) => page.locator('[data-slot="workspace-people-trigger"]');
const sharing = (page: Page) => page.locator('[data-slot="workspace-sharing"]');
/** Share in who has access: there only for a person who can share. */
const shareAction = (page: Page) => sharing(page).getByRole("button", { name: /^(Share workspace|Manage sharing)$/ });

/** Opens who has access from the header's people: a popover, or a sheet on a phone. */
async function openSharing(page: Page) {
	await people(page).click();
	await expect(sharing(page)).toBeVisible();
	return sharing(page);
}

async function closeSharing(page: Page) {
	await page.keyboard.press("Escape");
	await expect(sharing(page)).toBeHidden();
}

/**
 * The workspace page (`/?w=<slug>`), as a person finds its parts: by their headings and
 * names, so a test says what it does and only this object knows where each part sits.
 * Where things sit is for workspace-layout.spec.ts and workspace-layout-phone.spec.ts.
 */
export const workspacePage = {
	view,
	box: (page: Page) => page.locator('[data-slot="workspace-composer"] [data-slot="prompt-input"]'),
	field: (page: Page) => page.locator('[data-slot="workspace-composer"] textarea'),
	scrollToEnd: (page: Page) => view(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight })),
	/** Nothing covers the middle of the element where it is now: a click there reaches it without scrolling. */
	reachable: (target: Locator) =>
		target.evaluate((element) => {
			const { left, top, width, height } = element.getBoundingClientRect();
			return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
		}),

	chats,
	/** Your chats' rows: the five newest. */
	chatRows: (page: Page) => chats(page).getByRole("listitem"),
	/** Opens every chat in the side panel; there only when there are more than five. */
	viewAllChats: (page: Page) => chats(page).getByRole("button", { name: /^View all \d+ chats$/ }),
	/** Your chats with none in it yet. */
	noChats: (page: Page) => chats(page).getByText("No chats yet"),
	dashboards: section("Dashboards"),
	/** The card of the workspace's Instructions, Sources and Connectors. */
	about: section("About this workspace"),
	instructions,
	sources,
	/** Sources with nothing in it yet: the row that uploads the first files, and takes files dropped on it. */
	emptySources: (page: Page) => sources(page).locator('[data-slot="document-upload-area"]'),
	/** The Sources side panel: the one list of a workspace's documents, its uploads and why one failed. */
	sourcesPanel,
	/** Opens the Sources side panel from the page's row. */
	openSources: async (page: Page) => {
		await browseSources(page).click();
		await expect(sourcesPanel(page)).toBeVisible();
	},
	/** The page's row that opens the Sources side panel: there once the workspace has a document. */
	browseSources,
	documentRows: (page: Page) => sourcesPanel(page).locator('[data-slot="workspace-document"]'),
	connectors: section("Connectors"),

	people,
	sharing,
	openSharing,
	closeSharing,
	shareAction,
	/** Opens Share from the header's people. */
	openShare: async (page: Page) => {
		await openSharing(page);
		await shareAction(page).click();
	},

	/** Adds instructions from the empty Instructions section. */
	addInstructions: async (page: Page, text: string) => {
		await instructions(page).getByRole("button", { name: "Add instructions", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Instructions" });
		await dialog.getByRole("textbox", { name: "Instructions" }).fill(text);
		await dialog.getByRole("button", { name: "Save" }).click();
		await expect(dialog).toHaveCount(0);
	},
	/** Picks files with the empty Sources section's button. */
	uploadFromEmpty: async (page: Page, ...files: Upload[]) => {
		const chooser = page.waitForEvent("filechooser");
		await sources(page).getByRole("button", { name: "Upload files", exact: true }).click();
		await (await chooser).setFiles(files);
	},
};
