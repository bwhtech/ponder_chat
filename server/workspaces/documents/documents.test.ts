/**
 * Workspace documents with RAG Max: upload, what RAG Max reports of the reading, "Try
 * again", delete, the page of a citation, the source tools of a chat and what they cost,
 * and who may do what through the routes. On a real Postgres (TEST_DATABASE_URL), in a
 * schema of its own that the last step drops. RAG Max is a stand-in over HTTP
 * (rag/fake-rag-max.ts), so Ponder's real client runs against it.
 */
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { createRagClient } from "@ragmax/client";
import { Hono } from "hono";
import type { SignedInEnv } from "../../auth.ts";
import { DOCUMENT_TYPES } from "../../../shared/document-types.ts";
import { ANSWER_COST, FAKE_PROFILE, SEARCH_COST, SOURCE_COST, startFakeRagMax } from "../../rag/fake-rag-max.ts";
import { jsonBody } from "../../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../test-env.ts";
import type { WorkspaceDetail } from "../Workspaces.ts";
import type { DocumentLog, Documents as DocumentsService } from "./Documents.ts";
import type { SourceAnswer, SourceAnswerDraft, SourceToolCall } from "./source-tools.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_documents_${tag}`;
useTestSchema(schema);
const rag = await startFakeRagMax();
Object.assign(process.env, { RAG_URL: rag.url, RAG_API_KEY: rag.apiKey });

const { runPromise, dispose } = await import("../../runtime/runtime.ts");
const Threads = await import("../../threads/Threads.ts");
const AdminEvents = await import("../../admin/AdminEvents.ts");
const Runs = await import("../../telemetry/Runs.ts");
const Workspaces = await import("../Workspaces.ts");
const ConnectorStore = await import("../../mcp/ConnectorStore.ts");
const Invites = await import("../../people/Invites.ts");
const Teams = await import("../../teams/Teams.ts");
const Settings = await import("../../settings/Settings.ts");
const Documents = await import("./Documents.ts");
const { workspacesApi } = await import("../routes.ts");
const { runSourceTool } = await import("./source-tools.ts");
const { workspaceTurn } = await import("./turn.ts");

const who = { ana: `ana-${tag}`, bob: `bob-${tag}`, cy: `cy-${tag}`, dan: `dan-${tag}` } as const;
type Who = keyof typeof who;
const actor = (person: Who) => ({ id: who[person], email: `${person}@example.invalid` });
const ids = { workspace: "", other: "", manual: "", second: "" };

const documents = <A, E>(use: (service: DocumentsService["Service"]) => Effect.Effect<A, E>) => runPromise(Documents.Documents.use(use));
const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/workspaces", workspacesApi);
async function call<Body = unknown>(person: Who, method: string, path: string, body?: BodyInit, extraHeaders: Record<string, string> = {}) {
	const response = await app.request(path, { method, headers: { "x-test-user": who[person], ...extraHeaders }, body });
	const json = (response.headers.get("content-type") ?? "").includes("json");
	return {
		status: response.status,
		headers: response.headers,
		body: json ? await jsonBody<Body>(response) : (undefined as Body),
		bytes: json ? null : new Uint8Array(await response.arrayBuffer()),
	};
}

const pdf = (text: string) => new File([`%PDF-1.7\n${text}`], `${text}.pdf`, { type: "application/pdf" });
const form = (file: File) => {
	const body = new FormData();
	body.append("file", file);
	return body;
};
/** The workspace as someone who can only ask sees it: this is what the page polls. */
const seenBy = async (person: Who) => (await call<{ workspace: WorkspaceDetail }>(person, "GET", `/api/workspaces/${ids.workspace}`)).body.workspace.documents;
const sourceOf = async (documentId: string) =>
	(await database((sql) => sql<{ source_id: string }>`select source_id from workspace_documents where id = ${documentId}`))[0].source_id;
const runsOf = (functionId: string) =>
	database(
		(sql) =>
			sql<{
				id: string;
				user: string;
				cost: number;
				steps: number;
				model: string;
				finish_reason: string;
			}>`select id, "user", cost_usd::float8 as cost, steps, model, finish_reason from runs where function_id = ${functionId} order by created_at`,
	);

const drafts: SourceAnswerDraft[] = [];
const tool = (person: Who, call: SourceToolCall) =>
	runPromise(runSourceTool({ owner: who[person], workspaceId: ids.workspace, threadId: `thread-${tag}` }, call, (draft) => void drafts.push(draft)));

describe.skipIf(!base)("workspace documents, read by RAG Max", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const person of Object.keys(who) as Who[])
					yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${`${person}@example.invalid`}, ${person === "ana" ? "admin" : "user"})`;
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				yield* Invites.Invites.use((invites) => invites.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				const workspaces = yield* Workspaces.Workspaces;
				ids.workspace = (yield* workspaces.create(actor("ana"), { name: "Ward", description: "", instructions: "Answer for nurses.", icon: null })).id;
				ids.other = (yield* workspaces.create(actor("dan"), { name: "Dan's", description: "", instructions: "", icon: null })).id;
				yield* workspaces.setMember(actor("ana"), ids.workspace, who.bob, "ask");
				yield* workspaces.setMember(actor("ana"), ids.workspace, who.cy, "edit");
			}),
		);
	});
	afterAll(async () => {
		await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
		await rag.close();
	});

	it("an upload goes to RAG Max as a source of the workspace's knowledge base, and is Reading at once", async () => {
		const answer = await call<{ document: { id: string; status: string; name: string; pages: number } }>(
			"cy",
			"POST",
			`/api/workspaces/${ids.workspace}/documents`,
			form(pdf("ward manual")),
		);
		assert.strictEqual(answer.status, 201);
		ids.manual = answer.body.document.id;
		assert.deepStrictEqual([answer.body.document.status, answer.body.document.name, answer.body.document.pages], ["reading", "ward manual.pdf", 3]);
		const source = rag.sources.get(await sourceOf(ids.manual))!;
		assert.deepStrictEqual([source.knowledgeBase, source.name, source.status], [ids.workspace, "ward manual.pdf", "queued"]);
	});

	it("only a PDF, Word or Excel file is taken, the same file twice is refused, and a person who can only ask adds nothing", async () => {
		const text = await call<{ error: string }>("ana", "POST", `/api/workspaces/${ids.workspace}/documents`, form(new File(["# Notes"], "notes.md", { type: "text/markdown" })));
		assert.deepStrictEqual([text.status, text.body.error], [400, "“notes.md” can't be read. Upload a PDF, Word (.docx) or Excel (.xlsx) file."]);
		const notPdf = await call<{ error: string }>("ana", "POST", `/api/workspaces/${ids.workspace}/documents`, form(new File(["plain"], "fake.pdf", { type: "application/pdf" })));
		assert.strictEqual(notPdf.status, 400);
		const again = await call<{ error: string; reason: string }>("ana", "POST", `/api/workspaces/${ids.workspace}/documents`, form(pdf("ward manual")));
		assert.deepStrictEqual([again.status, again.body.error, again.body.reason], [400, "“ward manual.pdf” is already in this workspace.", "duplicate"]);
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${ids.workspace}/documents`, form(pdf("bob's file")))).status, 403);
		assert.strictEqual(rag.sources.size, 1);
		assert.strictEqual((await seenBy("bob")).length, 1);
	});

	it("a Word file is taken with its own type, and downloads as it was uploaded", async () => {
		const answer = await call<{ document: { id: string; mediaType: string } }>(
			"ana",
			"POST",
			`/api/workspaces/${ids.workspace}/documents`,
			form(new File(["PK leave policy"], "leave policy.docx")),
		);
		assert.deepStrictEqual([answer.status, answer.body.document.mediaType], [201, DOCUMENT_TYPES.docx]);
		const file = await call("bob", "GET", `/api/workspaces/${ids.workspace}/documents/${answer.body.document.id}/file`);
		assert.include(file.headers.get("content-disposition") ?? "", "attachment");
		await documents((service) => service.remove(actor("ana"), ids.workspace, answer.body.document.id));
	});

	it("a file that RAG Max can't open is refused in its words", async () => {
		const answer = await call<{ error: string }>("ana", "POST", `/api/workspaces/${ids.workspace}/documents`, form(new File(["not a zip"], "budget.xlsx")));
		assert.deepStrictEqual([answer.status, answer.body.error], [400, "budget.xlsx is not a PDF, Word (.docx) or Excel (.xlsx) file."]);
	});

	it("the workspace page shows what RAG Max reports: progress with its stage, then ready, with the cost recorded once", async () => {
		const sourceId = await sourceOf(ids.manual);
		rag.progress(sourceId, 0.4, "Read 2/5 pages, 1 with vision");
		await documents((service) => service.refresh(ids.workspace, { force: true }));
		assert.deepStrictEqual((await seenBy("bob"))[0].progress, { fraction: 0.4, stage: "Read 2/5 pages, 1 with vision" });
		rag.settle(sourceId, "ready");
		await documents((service) => service.refresh(ids.workspace, { force: true }));
		const [ready] = await seenBy("bob");
		assert.deepStrictEqual([ready.status, ready.progress, ready.error], ["ready", null, null]);
		// Asked again, nothing changes and nothing is counted twice.
		await documents((service) => service.refresh(ids.workspace));
		const spend = await runsOf("workspace-index");
		assert.deepStrictEqual(spend, [{ id: `workspace-index:${ids.manual}`, user: who.cy, cost: SOURCE_COST, steps: 2, model: "fake/reader", finish_reason: "stop" }]);
		const log = await call<DocumentLog>("ana", "GET", `/api/workspaces/${ids.workspace}/documents/${ids.manual}/log`);
		assert.deepStrictEqual(
			log.body.steps.map((step) => [step.step, step.costUsd]),
			[
				["uploaded", null],
				["ready", SOURCE_COST],
			],
		);
		// The log is for people who can edit.
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/documents/${ids.manual}/log`)).status, 403);
	});

	it("a document that failed says why, and Try again asks RAG Max to read it again", async () => {
		ids.second = (await documents((service) => service.upload(actor("ana"), ids.workspace, pdf("scanned form")))).id;
		const sourceId = await sourceOf(ids.second);
		rag.settle(sourceId, "failed", "The file has no page that can be read.");
		const failed = (await seenBy("bob")).find((document) => document.id === ids.second)!;
		assert.deepStrictEqual([failed.status, failed.error], ["failed", "The file has no page that can be read."]);
		// Only a failed document, and only by someone who can edit.
		assert.strictEqual((await call("ana", "POST", `/api/workspaces/${ids.workspace}/documents/${ids.manual}/retry`)).status, 409);
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${ids.workspace}/documents/${ids.second}/retry`)).status, 403);
		const retried = await call<{ document: { status: string } }>("cy", "POST", `/api/workspaces/${ids.workspace}/documents/${ids.second}/retry`);
		assert.deepStrictEqual([retried.status, retried.body.document.status, rag.sources.get(sourceId)!.status], [200, "reading", "queued"]);
		rag.settle(sourceId, "ready");
		assert.strictEqual((await seenBy("bob")).find((document) => document.id === ids.second)!.status, "ready");
		// The source's cost is a total: the row of the document is replaced, not added to.
		const spend = (await runsOf("workspace-index")).find((row) => row.id === `workspace-index:${ids.second}`)!;
		assert.deepStrictEqual([spend.cost, spend.steps], [SOURCE_COST * 2, 4]);
		const log = await documents((service) => service.log(actor("ana"), ids.workspace, ids.second));
		assert.deepStrictEqual(
			log.steps.map((step) => [step.generation, step.step]),
			[
				[1, "uploaded"],
				[1, "failed"],
				[2, "reindexed"],
				[2, "ready"],
			],
		);
	});

	it("a source that RAG Max no longer holds fails, and Try again sends the stored file once more", async () => {
		const lost = (await documents((service) => service.upload(actor("ana"), ids.workspace, pdf("lost file")))).id;
		const first = await sourceOf(lost);
		rag.sources.delete(first);
		assert.strictEqual((await seenBy("ana")).find((document) => document.id === lost)!.status, "failed");
		await documents((service) => service.retry(actor("ana"), ids.workspace, lost));
		const second = await sourceOf(lost);
		assert.notStrictEqual(second, first);
		assert.strictEqual(rag.sources.get(second)!.name, "lost file.pdf");
		await documents((service) => service.remove(actor("ana"), ids.workspace, lost));
	});

	it("Try again asks RAG Max before the document is Reading again, so a refresh in between can't fail the new reading", async () => {
		const document = (await documents((service) => service.upload(actor("ana"), ids.workspace, pdf("retry and refresh")))).id;
		const sourceId = await sourceOf(document);
		rag.settle(sourceId, "failed", "The file has no page that can be read.");
		assert.strictEqual((await seenBy("ana")).find((row) => row.id === document)!.status, "failed");
		// While RAG Max takes the retry, the page polls: its refresh sees the source's old "failed".
		let during = "";
		rag.hooks.retry = async () => {
			during = (await database((sql) => sql<{ status: string }>`select status from workspace_documents where id = ${document}`))[0].status;
			await seenBy("ana");
		};
		await documents((service) => service.retry(actor("ana"), ids.workspace, document)).finally(() => (rag.hooks.retry = undefined));
		assert.strictEqual(during, "failed");
		rag.settle(sourceId, "ready");
		assert.strictEqual((await seenBy("ana")).find((row) => row.id === document)!.status, "ready");
		await documents((service) => service.remove(actor("ana"), ids.workspace, document));
	});

	it("a Try again that meets a delete leaves no source in RAG Max", async () => {
		const document = (await documents((service) => service.upload(actor("ana"), ids.workspace, pdf("retry and delete")))).id;
		rag.sources.delete(await sourceOf(document));
		assert.strictEqual((await seenBy("ana")).find((row) => row.id === document)!.status, "failed");
		const before = [...rag.sources.keys()];
		// RAG Max lost the source, so Try again sends the stored file. The document is deleted while it is on its way.
		rag.hooks.add = async () => {
			rag.hooks.add = undefined;
			await documents((service) => service.remove(actor("ana"), ids.workspace, document));
		};
		const refused = await documents((service) => service.retry(actor("ana"), ids.workspace, document)).then(
			() => null,
			(error: unknown) => error,
		);
		assert.include(String(refused), "DocumentNotFound");
		assert.deepStrictEqual([...rag.sources.keys()], before);
	});

	it("a chat turn gets the names of the ready documents, and deep research gets passages with its message", async () => {
		const threadId = `thread-${tag}`;
		await runPromise(
			Threads.Threads.use((threads) => threads.save(threadId, who.bob, [{ id: "m1", role: "user", parts: [{ type: "text", text: "exit site care" }] }])).pipe(Effect.orDie),
		);
		const turn = Option.getOrThrow(await runPromise(workspaceTurn({ owner: who.bob, workspaceId: ids.workspace, threadId, research: false })));
		assert.deepStrictEqual([turn.name, turn.instructions, turn.excerpts], ["Ward", "Answer for nurses.", ""]);
		assert.deepStrictEqual(turn.sources, [
			{ name: "ward manual.pdf", pages: 3 },
			{ name: "scanned form.pdf", pages: 3 },
		]);
		const research = Option.getOrThrow(await runPromise(workspaceTurn({ owner: who.bob, workspaceId: ids.workspace, threadId, research: true })));
		assert.include(research.excerpts, "[1] ward manual.pdf, page 2\nA passage of ward manual.pdf about: exit site care");
		// Only the Ready documents' sources, in a fixed order.
		const ready = [await sourceOf(ids.manual), await sourceOf(ids.second)].sort();
		assert.deepStrictEqual(rag.searches.at(-1), { knowledgeBase: ids.workspace, query: "exit site care", sources: ready });
		// A person who cannot use the workspace gets no turn.
		assert.isTrue(Option.isNone(await runPromise(workspaceTurn({ owner: who.dan, workspaceId: ids.workspace, threadId, research: false }))));
	});

	it("ask_sources gives the checked answer, streams its drafts, ends the reply, and costs the asker credits once", async () => {
		const call: SourceToolCall = { name: "ask_sources", input: { question: "How often is the exit site cleaned?" }, toolCallId: "call-1", turnKey: "wrun-1" };
		const outcome = await tool("bob", call);
		assert.deepStrictEqual([outcome.failed, outcome.completesReply], [false, true]);
		const answer = outcome.output as SourceAnswer;
		assert.deepStrictEqual([answer.found, answer.text, answer.correctedFrom], [true, 'The answer to "How often is the exit site cleaned?" is on page 2.', null]);
		assert.deepStrictEqual(answer.claims[0].citations[0], {
			sourceId: await sourceOf(ids.manual),
			sourceName: "ward manual.pdf",
			page: 2,
			quote: "the exact words of the page",
			valid: true,
			evidence: "text",
		});
		// The page gets the step, the text as it is written, and then the checked answer, before the second read ends.
		assert.deepStrictEqual(drafts, [{ stage: "Answer" }, { text: answer.text.slice(0, Math.ceil(answer.text.length / 2)) }, { text: answer.text }, { answer }]);
		const ready = [await sourceOf(ids.manual), await sourceOf(ids.second)].sort();
		assert.deepStrictEqual(rag.asks.at(-1), {
			knowledgeBase: ids.workspace,
			question: "How often is the exit site cleaned?",
			key: "wrun-1/call-1",
			answerModel: null,
			sources: ready,
		});

		// The step runs again (a restart): the same run in RAG Max, and the same one row of spend.
		const asked = rag.asks.length;
		assert.deepStrictEqual((await tool("bob", call)).output, outcome.output);
		assert.strictEqual(rag.asks.length, asked);
		const spend = await runsOf("workspace-answer");
		assert.strictEqual(spend.length, 1);
		assert.deepStrictEqual([spend[0].user, spend[0].cost, spend[0].model, spend[0].finish_reason], [who.bob, ANSWER_COST, FAKE_PROFILE, "stop"]);
		// It is the person's reply: it costs credits, and counts as a reply.
		const charged = await database((sql) => sql<{ is_reply: boolean }>`select is_reply from charged_runs where id = ${spend[0].id}`);
		assert.deepStrictEqual(charged, [{ is_reply: true }]);
	});

	it("an answer that is not found goes back to the model: the reply goes on", async () => {
		rag.answer = () => ({ found: false, text: "The sources do not contain an answer.", claims: [], missing: ["visiting hours"], keyPages: null, verification: null });
		const outcome = await tool("bob", { name: "ask_sources", input: { question: "What are the visiting hours?" }, toolCallId: "call-2", turnKey: "wrun-1" });
		rag.answer = undefined;
		assert.deepStrictEqual([outcome.failed, outcome.completesReply, (outcome.output as SourceAnswer).found], [false, false, false]);
		const spend = (await runsOf("workspace-answer")).at(-1)!;
		assert.strictEqual(spend.finish_reason, "tool-calls");
		assert.deepStrictEqual(await database((sql) => sql<{ is_reply: boolean }>`select is_reply from charged_runs where id = ${spend.id}`), [{ is_reply: false }]);
	});

	it("an answer that a second read corrected says what it replaced", async () => {
		rag.answer = () => ({ text: "25 days", verification: { verdict: "different", model: "fake/verifier", where: "row 3", revisedFrom: "24 days" } });
		const outcome = await tool("bob", { name: "ask_sources", input: { question: "How many days of leave?" }, toolCallId: "call-3", turnKey: "wrun-1" });
		rag.answer = undefined;
		assert.deepStrictEqual([(outcome.output as SourceAnswer).text, (outcome.output as SourceAnswer).correctedFrom], ["25 days", "24 days"]);
	});

	it("search_sources, read_pages and list_sources give the model text, as the app's spend, and never end the reply", async () => {
		const found = await tool("bob", { name: "search_sources", input: { query: "peritonitis doses" }, toolCallId: "call-4", turnKey: "wrun-1" });
		assert.deepStrictEqual([found.failed, found.completesReply], [false, false]);
		assert.strictEqual((found.output as { passages: { sourceName: string }[] }).passages[0].sourceName, "ward manual.pdf");
		const spend = await runsOf("workspace-search");
		assert.deepStrictEqual(spend.at(-1), { id: "workspace-search:wrun-1:call-4", user: who.bob, cost: SEARCH_COST, steps: 2, model: "fake/embedder", finish_reason: "stop" });
		// The app's spend costs no credits.
		assert.deepStrictEqual(await database((sql) => sql`select id from charged_runs where function_id = 'workspace-search'`), []);

		const listed = await tool("bob", { name: "list_sources", input: {}, toolCallId: "call-5", turnKey: "wrun-1" });
		const sources = (listed.output as { sources: { id: string; name: string }[] }).sources;
		assert.deepStrictEqual(
			sources.map((source) => source.name),
			["ward manual.pdf", "scanned form.pdf"],
		);
		const read = await tool("bob", { name: "read_pages", input: { source_id: sources[0].id, from: 2 }, toolCallId: "call-6", turnKey: "wrun-1" });
		assert.deepStrictEqual((read.output as { pages: { page: number; text: string }[] }).pages, [{ page: 2, text: "Page 2 of ward manual.pdf." }]);
	});

	it("a source that Ponder does not know never reaches a chat: the tools and search use only the Ready documents", async () => {
		// As an upload cut short would leave it: in RAG Max, ready, and in no document of Ponder's.
		const stray = await createRagClient({ url: rag.url, apiKey: rag.apiKey })
			.knowledgeBase(ids.workspace)
			.sources.add({ name: "stray.pdf", bytes: new TextEncoder().encode("%PDF-1.7\nstray") });
		rag.settle(stray.id, "ready");
		try {
			const listed = await tool("bob", { name: "list_sources", input: {}, toolCallId: "call-s1", turnKey: "wrun-stray" });
			assert.notInclude(
				(listed.output as { sources: { name: string }[] }).sources.map((source) => source.name),
				"stray.pdf",
			);
			const found = await tool("bob", { name: "search_sources", input: { query: "stray" }, toolCallId: "call-s2", turnKey: "wrun-stray" });
			assert.notInclude(
				(found.output as { passages: { sourceName: string }[] }).passages.map((passage) => passage.sourceName),
				"stray.pdf",
			);
			const read = await tool("bob", { name: "read_pages", input: { source_id: stray.id }, toolCallId: "call-s3", turnKey: "wrun-stray" });
			assert.isTrue(read.failed);
			await tool("bob", { name: "ask_sources", input: { question: "What does the stray file say?" }, toolCallId: "call-s4", turnKey: "wrun-stray" });
			assert.notInclude(rag.asks.at(-1)!.sources ?? [], stray.id);
		} finally {
			rag.sources.delete(stray.id);
		}
	});

	it("a tool error is the model's to read, a person without access gets nothing, and RAG Max out of reach fails the step", async () => {
		const bad = await tool("bob", { name: "read_pages", input: { source_id: "00000000-0000-4000-8000-000000000000", from: 1 }, toolCallId: "call-7", turnKey: "wrun-1" });
		assert.deepStrictEqual([bad.failed, bad.completesReply], [true, false]);
		assert.include(String(bad.output), "No source");
		const outsider = await tool("dan", { name: "ask_sources", input: { question: "Anything?" }, toolCallId: "call-8", turnKey: "wrun-2" });
		assert.deepStrictEqual([outsider.failed, outsider.output], [true, "This chat's workspace can no longer be used."]);
		assert.notStrictEqual(rag.asks.at(-1)!.key, "wrun-2/call-8");
		rag.down = true;
		const error = await tool("bob", { name: "ask_sources", input: { question: "Anything?" }, toolCallId: "call-9", turnKey: "wrun-1" }).then(
			() => null,
			(failure: { _tag?: string; code?: string }) => failure,
		);
		rag.down = false;
		assert.deepStrictEqual([error?._tag, error?.code], ["RagFailed", "unavailable"]);
	});

	it("ask_sources retries a cached model_error run once under a fresh deterministic key and returns a clean error if both fail", async () => {
		const before = rag.asks.length;
		rag.failRun = (_question, key) => (key === "wrun-retry/call-r1" ? { code: "model_error", message: "The model did not return JSON.", retryable: true } : null);
		try {
			const call: SourceToolCall = { name: "ask_sources", input: { question: "Is chewing tobacco allowed?" }, toolCallId: "call-r1", turnKey: "wrun-retry" };
			const outcome = await tool("bob", call);
			assert.deepStrictEqual([outcome.failed, outcome.completesReply], [false, true]);
			assert.strictEqual((outcome.output as SourceAnswer).found, true);
			assert.deepStrictEqual(
				rag.asks.slice(before).map((ask) => ask.key),
				["wrun-retry/call-r1", "wrun-retry:retry-1/call-r1"],
			);
			// Replaying the same step hits both cached keys and starts no third run.
			const asked = rag.asks.length;
			assert.deepStrictEqual((await tool("bob", call)).output, outcome.output);
			assert.strictEqual(rag.asks.length, asked);
		} finally {
			rag.failRun = undefined;
		}

		const beforeFail = rag.asks.length;
		rag.failRun = () => ({ code: "model_error", message: "The model did not return JSON.", retryable: true });
		try {
			const outcome = await tool("bob", { name: "ask_sources", input: { question: "Still failing?" }, toolCallId: "call-f1", turnKey: "wrun-fail" });
			assert.deepStrictEqual(outcome, { failed: true, completesReply: false, output: "The model did not return JSON." });
			assert.deepStrictEqual(
				rag.asks.slice(beforeFail).map((ask) => ask.key),
				["wrun-fail/call-f1", "wrun-fail:retry-1/call-f1"],
			);
		} finally {
			rag.failRun = undefined;
		}
	});

	it("a citation's page opens as a picture with the quote's place, for everyone who can ask and nobody else", async () => {
		const sourceId = await sourceOf(ids.manual);
		const path = `/api/workspaces/${ids.workspace}/sources/${sourceId}/pages/2`;
		const image = await call("bob", "GET", `${path}/image`);
		assert.deepStrictEqual([image.status, [...image.bytes!.slice(0, 2)], image.bytes![4]], [200, [0xff, 0xd8], 2]);
		const imageEtag = image.headers.get("etag");
		assert.isString(imageEtag);
		// Conditional revalidation returns 304 for authorized users and 404 for outsiders.
		const cachedImage = await call("bob", "GET", `${path}/image`, undefined, { "if-none-match": imageEtag! });
		assert.strictEqual(cachedImage.status, 304);
		assert.strictEqual(cachedImage.headers.get("etag"), imageEtag);
		assert.strictEqual((await call("dan", "GET", `${path}/image`, undefined, { "if-none-match": imageEtag! })).status, 404);

		// Uploaded file endpoint also returns ETag and supports 304 revalidation after access check.
		const filePath = `/api/workspaces/${ids.workspace}/documents/${ids.manual}/file`;
		const fileRes = await call("bob", "GET", filePath);
		assert.strictEqual(fileRes.status, 200);
		const fileEtag = fileRes.headers.get("etag");
		assert.isString(fileEtag);
		assert.strictEqual((await call("bob", "GET", filePath, undefined, { "if-none-match": fileEtag! })).status, 304);
		assert.strictEqual((await call("dan", "GET", filePath, undefined, { "if-none-match": fileEtag! })).status, 404);

		const marks = await call<{ highlight: { x: number; y: number; w: number; h: number }[] }>(
			"bob",
			"GET",
			`${path}/highlight?quote=${encodeURIComponent("the exact words of the page")}`,
		);
		assert.deepStrictEqual(marks.body.highlight, [{ x: 0.1, y: 0.2, w: 0.5, h: 0.03 }]);
		// Not a workspace of theirs, not a source of this workspace, not a page: all "Not found".
		assert.strictEqual((await call("dan", "GET", `${path}/image`)).status, 404);
		assert.strictEqual((await call("dan", "GET", `/api/workspaces/${ids.other}/sources/${sourceId}/pages/2/image`)).status, 404);
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/sources/${sourceId}/pages/99/image`)).status, 404);
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/sources/${sourceId}/pages/x/image`)).status, 404);

		// A document's rendered page addressed by document id (for the side viewer): same access, ETag and 304 behavior.
		const docPagePath = `/api/workspaces/${ids.workspace}/documents/${ids.manual}/pages/2/image`;
		const docPage = await call("bob", "GET", docPagePath);
		assert.deepStrictEqual([docPage.status, [...docPage.bytes!.slice(0, 2)], docPage.bytes![4]], [200, [0xff, 0xd8], 2]);
		assert.strictEqual(docPage.headers.get("etag"), imageEtag);
		assert.strictEqual(docPage.headers.get("cache-control"), "private, no-cache");
		assert.strictEqual(docPage.headers.get("x-content-type-options"), "nosniff");
		assert.strictEqual((await call("bob", "GET", docPagePath, undefined, { "if-none-match": imageEtag! })).status, 304);
		assert.strictEqual((await call("dan", "GET", docPagePath, undefined, { "if-none-match": imageEtag! })).status, 404);
		assert.strictEqual((await call("dan", "GET", `/api/workspaces/${ids.other}/documents/${ids.manual}/pages/2/image`)).status, 404);
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/documents/${ids.manual}/pages/99/image`)).status, 404);
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/documents/${ids.manual}/pages/0/image`)).status, 404);
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${ids.workspace}/documents/unknown/pages/1/image`)).status, 404);
	});

	it("widens workspace_documents_reading to (workspace_id, reading_since) idempotently", async () => {
		const indexDef = () => database((sql) => sql<{ indexdef: string }>`select indexdef from pg_indexes where schemaname = ${schema} and indexname = 'workspace_documents_reading'`);
		assert.include((await indexDef())[0]?.indexdef ?? "", "(workspace_id, reading_since)");
		// Simulate an older database with the legacy (reading_since) index and re-run migration.
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql`drop index workspace_documents_reading`;
				yield* sql`create index workspace_documents_reading on workspace_documents (reading_since) where status = 'reading'`;
			}),
		);
		await runPromise(Workspaces.Workspaces.use((service) => service.migrate));
		assert.include((await indexDef())[0]?.indexdef ?? "", "(workspace_id, reading_since)");
		await runPromise(Workspaces.Workspaces.use((service) => service.migrate));
		assert.include((await indexDef())[0]?.indexdef ?? "", "(workspace_id, reading_since)");
	});

	it("documents from before RAG Max are sent to it once: a PDF is read again, and a file of another type says why it is not", async () => {
		const legacy = { pdf: `legacy-pdf-${tag}`, text: `legacy-text-${tag}` };
		await database((sql) =>
			Effect.all([
				sql`insert into workspace_documents (id, workspace_id, name, media_type, size, data, status, added_by) values (${legacy.pdf}, ${ids.workspace}, 'old handbook.pdf', 'application/pdf', 20, ${Buffer.from("%PDF-1.7\nold handbook")}, 'ready', ${who.ana})`,
				sql`insert into workspace_documents (id, workspace_id, name, media_type, size, data, status, added_by) values (${legacy.text}, ${ids.workspace}, 'notes.md', 'text/markdown', 7, ${Buffer.from("# Notes")}, 'ready', ${who.ana})`,
			]),
		);
		assert.deepStrictEqual(await documents((service) => service.sendUnsent), { sent: 1, notPdf: 1 });
		const seen = await seenBy("ana");
		const pdfRow = seen.find((document) => document.id === legacy.pdf)!;
		const textRow = seen.find((document) => document.id === legacy.text)!;
		assert.strictEqual(pdfRow.status, "reading");
		assert.strictEqual(rag.sources.get(await sourceOf(legacy.pdf))!.name, "old handbook.pdf");
		assert.deepStrictEqual([textRow.status, textRow.error], ["failed", "Only PDF, Word and Excel documents can be read now. Upload this document as one of them."]);
		// Run again, it sends nothing: the PDF has its source, and the text file was told once.
		assert.deepStrictEqual(await documents((service) => service.sendUnsent), { sent: 0, notPdf: 1 });
		for (const id of [legacy.pdf, legacy.text]) await documents((service) => service.remove(actor("ana"), ids.workspace, id));
	});

	it("a delete removes the source from RAG Max first, so a document that Ponder forgot never answers", async () => {
		const sourceId = await sourceOf(ids.second);
		rag.down = true;
		const refused = await call<{ error: string }>("ana", "DELETE", `/api/workspaces/${ids.workspace}/documents/${ids.second}`);
		rag.down = false;
		assert.deepStrictEqual([refused.status, refused.body.error], [503, "Documents can't be reached right now. Try again in a moment."]);
		assert.strictEqual((await seenBy("ana")).length, 2);
		assert.strictEqual((await call("bob", "DELETE", `/api/workspaces/${ids.workspace}/documents/${ids.second}`)).status, 403);
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${ids.workspace}/documents/${ids.second}`)).status, 200);
		assert.isFalse(rag.sources.has(sourceId));
		assert.deepStrictEqual(
			(await seenBy("ana")).map((document) => document.id),
			[ids.manual],
		);
	});

	it("a deleted workspace's knowledge base is removed from RAG Max by the sweep, also after RAG Max was out of reach", async () => {
		await runPromise(Workspaces.Workspaces.use((workspaces) => workspaces.remove(actor("ana"), ids.workspace)));
		rag.down = true;
		assert.strictEqual(await documents((service) => service.removeLeftKnowledgeBases), 1);
		rag.down = false;
		assert.deepStrictEqual(rag.removed, []);
		assert.strictEqual(await documents((service) => service.removeLeftKnowledgeBases), 1);
		assert.deepStrictEqual(rag.removed, [ids.workspace]);
		assert.strictEqual(rag.sources.size, 0);
		assert.strictEqual(await documents((service) => service.removeLeftKnowledgeBases), 0);
	});
});
