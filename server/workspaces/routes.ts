import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import * as Effect from "effect/Effect";
import { z } from "zod";
import { MAX_INSTRUCTIONS } from "../../shared/workspaces.ts";
import type { SignedInEnv } from "../auth.ts";
import { fileHeaders } from "../files.ts";
import * as McpClients from "../mcp/McpClients.ts";
import * as Accounts from "../people/Accounts.ts";
import type * as Rag from "../rag/Rag.ts";
import { limitPerPerson } from "../rate-limit.ts";
import { route } from "../runtime/route.ts";
import { documentUploadLimit } from "../upload-limit.ts";
import { validate } from "../validate.ts";
import * as Documents from "./documents/Documents.ts";
import { workspaceConnectorsApi } from "./connector-routes.ts";
import { workspaceDashboardsApi } from "./dashboards/routes.ts";
import * as Workspaces from "./Workspaces.ts";

/**
 * /api/workspaces and /api/people (Workspaces.ts, documents/Documents.ts). A workspace
 * the person cannot use answers 404, never 403, so an answer does not show that it
 * exists. A person who can use it, but not for this, gets 403 with a message the page
 * can show. A document that is not in the workspace is a 404 too.
 *
 * GET /:id also takes the workspace's slug (slug.ts), as the page's address has it; the
 * other routes take its id, which the page has from that answer.
 */
type Env = SignedInEnv;

const actorOf = (c: Context<Env>): Workspaces.Actor => ({ id: c.get("user").id, email: c.get("user").email });
const workspaces = <A, E>(use: (service: Workspaces.Workspaces["Service"]) => Effect.Effect<A, E>) => Workspaces.Workspaces.use(use);
const documents = <A, E>(use: (service: Documents.Documents["Service"]) => Effect.Effect<A, E>) => Documents.Documents.use(use);

const perPerson = limitPerPerson("upload", (c: Context<Env>) => c.get("user").id);

/** A JSON body that fits the schema, or a 400 with the first problem. */
const body = <Schema extends z.ZodType>(schema: Schema) => validate("json", schema, { error: "Check the values and try again." });

const name = z.string().trim().min(1).max(80);
const description = z.string().trim().max(500);
const instructions = z.string().max(MAX_INSTRUCTIONS);
const icon = z
	.string()
	.trim()
	.max(40)
	.nullable()
	.transform((value) => value || null);

const createBody = z.object({
	name,
	description: description.default(""),
	instructions: instructions.default(""),
	icon: icon.default(null),
});
const updateBody = z.object({ name: name.optional(), description: description.optional(), instructions: instructions.optional(), icon: icon.optional() });
const memberBody = z.object({ access: z.enum(["ask", "edit"]) });
const orgAccessBody = z.object({ orgAccess: z.enum(["none", "ask"]) });
// A repeated or odd query value is ignored, not refused.
const peopleQuery = z.object({
	q: z
		.string()
		.default("")
		.catch("")
		.transform((q) => q.slice(0, 200)),
});

const notFound = (_: Workspaces.WorkspaceNotFound | Documents.DocumentNotFound, c: Context) => c.json({ error: "Not found" }, 404);
const refused = (error: Workspaces.WorkspaceRefused, c: Context) => c.json({ error: error.message }, 403);
const sharingErrors = { WorkspaceNotFound: notFound, WorkspaceRefused: refused } as const;
const documentErrors = { WorkspaceNotFound: notFound, WorkspaceRefused: refused, DocumentNotFound: notFound } as const;
/** RAG Max, which reads and searches the documents, did not do it: its own words when the person can act on them, else that it is out of reach. */
const ragFailed = (error: Rag.RagFailed, c: Context) =>
	c.json({ error: error.code === "unavailable" ? "Documents can't be reached right now. Try again in a moment." : error.message }, error.retryable ? 503 : 400);
/** A page number from the address: a whole number from 1. */
const pageOf = (c: Context<Env>) => {
	const page = Number(c.req.param("page"));
	return Number.isInteger(page) && page >= 1 ? page : null;
};
const quoteQuery = z.object({ quote: z.string().max(2_000).default("").catch("") });

function etagOf(bytes: Uint8Array): string {
	return `"${createHash("sha256").update(bytes).digest("base64url")}"`;
}

function etagMatches(header: string | undefined, etag: string): boolean {
	if (!header) return false;
	const target = etag.replace(/^W\//, "");
	for (const part of header.split(",")) {
		const trimmed = part.trim();
		if (trimmed === "*" || trimmed.replace(/^W\//, "") === target) return true;
	}
	return false;
}

function pageImageResponse(page: Documents.DocumentPage, ifNoneMatch: string | undefined, c: Context<Env>) {
	const etag = etagOf(page.image);
	const headers = { "Content-Type": page.mediaType, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", ETag: etag };
	if (etagMatches(ifNoneMatch, etag)) return new Response(null, { status: 304, headers });
	return c.body(new Uint8Array(page.image), 200, headers);
}

/**
 * The workspace as the person sees it. While one of its documents is Reading, what RAG Max reports of them is
 * copied in first (Documents.refresh): the page asks again every few seconds until none is (web/workspaces/poller.ts).
 */
const detail = (actor: Workspaces.Actor, idOrSlug: string) =>
	Effect.gen(function* () {
		const workspace = yield* workspaces((service) => service.get(actor.id, idOrSlug));
		if (!workspace.documents.some((document) => document.status === "reading")) return workspace;
		yield* documents((service) => service.refresh(workspace.id));
		const refreshed = yield* documents((service) => service.list(workspace.id));
		return { ...workspace, documents: refreshed };
	});

export const workspacesApi = new Hono<Env>()
	// The sidebar's list. Also in the chat page's boot data (boot-page.ts).
	.get("/", (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.list(actorOf(c).id)),
				(list) => c.json({ workspaces: list }),
			),
		),
	)

	.post("/", body(createBody), (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.create(actorOf(c), c.req.valid("json"))),
				(workspace) => c.json({ workspace }, 201),
			),
		),
	)

	.get("/:id", (c) =>
		route(
			c,
			Effect.map(detail(actorOf(c), c.req.param("id")), (workspace) => c.json({ workspace })),
			{
				WorkspaceNotFound: notFound,
			},
		),
	)

	.patch("/:id", body(updateBody), (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.update(actorOf(c), c.req.param("id"), c.req.valid("json"))),
				(workspace) => c.json({ workspace }),
			),
			{
				WorkspaceNotFound: notFound,
				WorkspaceRefused: refused,
			},
		),
	)

	// Sharing, one change at a time (Workspaces.ts). Each answers the workspace as the person sees it now.
	.put("/:id/members/:userId", body(memberBody), (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.setMember(actorOf(c), c.req.param("id"), c.req.param("userId"), c.req.valid("json").access)),
				(workspace) => c.json({ workspace }),
			),
			{
				...sharingErrors,
				UnknownPerson: (error, c) => c.json({ error: error.message }, 400),
			},
		),
	)

	.delete("/:id/members/:userId", (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.removeMember(actorOf(c), c.req.param("id"), c.req.param("userId"))),
				(workspace) => c.json({ workspace }),
			),
			sharingErrors,
		),
	)

	// A team, at Can ask or Can edit: every member of the team has it while the team is active.
	.put("/:id/teams/:teamId", body(memberBody), (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.setTeam(actorOf(c), c.req.param("id"), c.req.param("teamId"), c.req.valid("json").access)),
				(workspace) => c.json({ workspace }),
			),
			{
				...sharingErrors,
				TeamNotFound: (_, c) => c.json({ error: "Not found" }, 404),
			},
		),
	)

	.delete("/:id/teams/:teamId", (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.removeTeam(actorOf(c), c.req.param("id"), c.req.param("teamId"))),
				(workspace) => c.json({ workspace }),
			),
			sharingErrors,
		),
	)

	// General access: everyone in the organisation can ask ("ask"), or only the people added ("none").
	.put("/:id/access", body(orgAccessBody), (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.setOrgAccess(actorOf(c), c.req.param("id"), c.req.valid("json").orgAccess)),
				(workspace) => c.json({ workspace }),
			),
			sharingErrors,
		),
	)

	// The person's own pin, at the top of their list: anyone who can use the workspace. Nobody else sees it.
	.put("/:id/pin", (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.pin(actorOf(c).id, c.req.param("id"), true)),
				() => c.json({ pinned: true }),
			),
			{
				WorkspaceNotFound: notFound,
			},
		),
	)

	.delete("/:id/pin", (c) =>
		route(
			c,
			Effect.map(
				workspaces((service) => service.pin(actorOf(c).id, c.req.param("id"), false)),
				() => c.json({ pinned: false }),
			),
			{
				WorkspaceNotFound: notFound,
			},
		),
	)

	.delete("/:id", (c) =>
		route(
			c,
			Effect.gen(function* () {
				const connectionIds = yield* workspaces((service) => service.remove(actorOf(c), c.req.param("id")));
				yield* McpClients.McpClients.use((clients) => Effect.forEach(connectionIds, (id) => clients.forget(id), { discard: true }));
				return c.json({ ok: true });
			}),
			{
				WorkspaceNotFound: notFound,
				WorkspaceRefused: refused,
			},
		),
	)

	// A document: the form's `file`, a PDF, Word or Excel file. RAG Max reads and indexes it in the background. Answers at once, with the document "reading".
	// The upload is a form, read by the route: a form validator would turn "too large" (documentUploadLimit) into a 400.
	.post("/:id/documents", perPerson, documentUploadLimit, async (c) => {
		const form = await c.req.formData();
		const file = form.get("file");
		if (!(file instanceof File)) return c.json({ error: "No file in the upload." }, 400);
		return route(
			c,
			Effect.map(
				documents((service) => service.upload(actorOf(c), c.req.param("id"), file)),
				(document) => c.json({ document }, 201),
			),
			{
				WorkspaceNotFound: notFound,
				WorkspaceRefused: refused,
				DocumentRefused: (error, c) => c.json({ error: Documents.refusalText(file.name, error), reason: error.reason }, 400),
				RagFailed: ragFailed,
			},
		);
	})

	.delete("/:id/documents/:doc", (c) =>
		route(
			c,
			Effect.map(
				documents((service) => service.remove(actorOf(c), c.req.param("id"), c.req.param("doc"))),
				() => c.json({ ok: true }),
			),
			{ ...documentErrors, RagFailed: ragFailed },
		),
	)

	// A page of a document as a picture, for a citation of an answer: anyone who can ask. The document is named by
	// its source, as the citation names it. Cached only to be checked again, as the file is.
	.get("/:id/sources/:source/pages/:page/image", async (c) => {
		const number = pageOf(c);
		if (number === null) return c.json({ error: "Not found" }, 404);
		const ifNoneMatch = c.req.header("if-none-match");
		return route(
			c,
			Effect.map(
				documents((service) => service.page(actorOf(c), c.req.param("id"), c.req.param("source"), number, "")),
				(page) => pageImageResponse(page, ifNoneMatch, c),
			),
			{ ...documentErrors, RagFailed: ragFailed },
		);
	})

	// Where a citation's quote stands on that page: rectangles, as shares of the page's width and height.
	.get("/:id/sources/:source/pages/:page/highlight", validate("query", quoteQuery), async (c) => {
		const number = pageOf(c);
		if (number === null) return c.json({ error: "Not found" }, 404);
		return route(
			c,
			Effect.map(
				documents((service) => service.page(actorOf(c), c.req.param("id"), c.req.param("source"), number, c.req.valid("query").quote)),
				(page) => c.json({ highlight: page.highlight }),
			),
			{ ...documentErrors, RagFailed: ragFailed },
		);
	})

	// The document's log, for the Details view: people who can edit only.
	.get("/:id/documents/:doc/log", (c) =>
		route(
			c,
			Effect.map(
				documents((service) => service.log(actorOf(c), c.req.param("id"), c.req.param("doc"))),
				(log) => c.json(log),
			),
			documentErrors,
		),
	)

	// The uploaded file, for the side viewer: anyone who can ask. Cached only to be checked again
	// (no-cache), so a person who loses the workspace can't open it from the browser's cache.
	.get("/:id/documents/:doc/file", (c) => {
		const ifNoneMatch = c.req.header("if-none-match");
		return route(
			c,
			Effect.map(
				documents((service) => service.file(actorOf(c), c.req.param("id"), c.req.param("doc"))),
				(file) => {
					const etag = etagOf(file.data);
					const headers = { ...fileHeaders(file.name, file.mediaType), "Cache-Control": "private, no-cache", ETag: etag };
					if (etagMatches(ifNoneMatch, etag)) return new Response(null, { status: 304, headers });
					return c.body(new Uint8Array(file.data), 200, headers);
				},
			),
			documentErrors,
		);
	})

	// A rendered page of a document (Word, Excel), for the side viewer: anyone who can ask.
	// Cached only to be checked again (no-cache), as the file and citation pages are.
	.get("/:id/documents/:doc/pages/:page/image", async (c) => {
		const number = pageOf(c);
		if (number === null) return c.json({ error: "Not found" }, 404);
		const ifNoneMatch = c.req.header("if-none-match");
		return route(
			c,
			Effect.map(
				documents((service) => service.documentPage(actorOf(c), c.req.param("id"), c.req.param("doc"), number)),
				(page) => pageImageResponse(page, ifNoneMatch, c),
			),
			{ ...documentErrors, RagFailed: ragFailed },
		);
	})

	// "Try again", for a document that failed.
	.post("/:id/documents/:doc/retry", (c) =>
		route(
			c,
			Effect.map(
				documents((service) => service.retry(actorOf(c), c.req.param("id"), c.req.param("doc"))),
				(document) => c.json({ document }),
			),
			{
				...documentErrors,
				DocumentNotFailed: (error, c) => c.json({ error: error.message }, 409),
			},
		),
	)

	// Workspace-level MCP connectors (connector-routes.ts).
	.route("/", workspaceConnectorsApi)

	// Workspace Dashboards (dashboards/routes.ts): 404 without PONDER_EMBED_HOST.
	.route("/", workspaceDashboardsApi);

/** /api/people?q=: the people picker of the Share dialog. Any signed-in person; at most 20, with id, name and email. */
export const peopleApi = new Hono<Env>().get("/", validate("query", peopleQuery), (c) =>
	route(
		c,
		Effect.map(
			Accounts.Accounts.use((accounts) => accounts.search(c.req.valid("query").q)),
			(people) => c.json({ people }),
		),
	),
);
