import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AddressInfo } from "node:net";
import type { Answer, AnswerResult, Source, SourceStatus, Usage } from "rag-max-client";

/**
 * A stand-in for the RAG Max server in the tests and the e2e tests: the outside system, so
 * Ponder's real client (rag-max-client) and its real routes run against it over HTTP. Set
 * RAG_URL to `url` and RAG_API_KEY to `apiKey` before the app's layer is built.
 *
 * It keeps sources in memory and does no reading: a new source is "queued" until the test
 * moves it (`progress`, `settle`). A search gives one passage of each ready source. An ask
 * streams a step, two drafts, the checked answer and a final answer, which `answer` decides; by default it is
 * found, with one citation of the first ready source. The same key gives the same run.
 * Each source, search and ask reports a cost, so the tests can check what Ponder records.
 */
export const SOURCE_COST = 0.004;
export const SEARCH_COST = 0.0002;
export const ANSWER_COST = 0.03;
export const FAKE_PROFILE = "rag-max-test";

/** A source, and the bytes of its file, to know the same file again. */
type FakeSource = Source & { content: number[] };
type FakeRun = { id: string; knowledgeBase: string; key: string; question: string; answerModel: string | null; result: AnswerResult };

export type FakeRagMax = {
	url: string;
	apiKey: string;
	/** Every source it holds, by id. */
	sources: Map<string, FakeSource>;
	/** The asks it got, in order: a second call with the same key adds none. */
	asks: { knowledgeBase: string; question: string; key: string; answerModel: string | null }[];
	searches: { knowledgeBase: string; query: string }[];
	/** The knowledge bases that were removed, in order. */
	removed: string[];
	/** What an ask answers, in place of the default. */
	answer?: (question: string) => Partial<Answer>;
	/** True: every request gets 503, as when RAG Max is out of reach. */
	down: boolean;
	/** A source's reading goes on: its share done and what it does now. */
	progress: (sourceId: string, fraction: number, stage: string) => void;
	/** A source's reading ends. */
	settle: (sourceId: string, status: "ready" | "failed", error?: string) => void;
	close: () => Promise<void>;
};

const usage = (usd: number, calls: number, model: string): Usage => ({
	usd,
	promptTokens: 1000 * calls,
	completionTokens: 100 * calls,
	calls,
	byModel: [{ model, calls, usd, promptTokens: 1000 * calls, completionTokens: 100 * calls }],
	unresolvedCalls: 0,
	revision: calls,
});

export async function startFakeRagMax(): Promise<FakeRagMax> {
	const sources = new Map<string, FakeSource>();
	const runs = new Map<string, FakeRun>();
	const fake: FakeRagMax = {
		url: "",
		apiKey: "rag_test_key",
		sources,
		asks: [],
		searches: [],
		removed: [],
		down: false,
		progress: (sourceId, fraction, stage) => Object.assign(sources.get(sourceId)!, { status: "reading" satisfies SourceStatus, progress: fraction, stage }),
		settle: (sourceId, status, error) => {
			const source = sources.get(sourceId)!;
			// A second reading costs again: the usage is the total so far.
			const calls = source.usage.calls + 2;
			Object.assign(source, { status, progress: status === "ready" ? 1 : source.progress, stage: null, error: error ?? null, usage: usage(SOURCE_COST * (calls / 2), calls, "fake/reader"), readyAt: status === "ready" ? new Date().toISOString() : null });
		},
		close: async () => undefined,
	};
	const shown = ({ content: _content, ...source }: FakeSource): Source => source;
	const inBase = (knowledgeBase: string) => [...sources.values()].filter((source) => source.knowledgeBase === knowledgeBase);
	const error = (code: string, message: string, retryable = false) => ({ error: { code, message, retryable } });

	const app = new Hono();
	app.use(async (c, next) => {
		if (fake.down) return c.json(error("unavailable", "RAG Max is down.", true), 503);
		if (c.req.header("authorization") !== `Bearer ${fake.apiKey}`) return c.json(error("unauthorized", "Send an API key."), 401);
		await next();
	});
	const source = (knowledgeBase: string, id: string) => {
		const found = sources.get(id);
		return found?.knowledgeBase === knowledgeBase ? found : undefined;
	};
	const missing = (id: string) => error("not_found", `No source ${id}.`);

	app.post("/v1/knowledge-bases/:kb/sources", async (c) => {
		const file = (await c.req.formData()).get("file");
		if (!(file instanceof File)) return c.json(error("invalid", "Send the PDF as the form field `file`."), 400);
		const content = [...new Uint8Array(await file.arrayBuffer())];
		if (!Buffer.from(content.slice(0, 1024)).includes("%PDF-")) return c.json(error("invalid", `${file.name} is not a PDF.`), 400);
		// The same file twice in one knowledge base is one source.
		const same = inBase(c.req.param("kb")).find((other) => other.content.length === content.length && other.content.every((byte, index) => byte === content[index]));
		if (same) return c.json(shown(same));
		const added: FakeSource = { id: crypto.randomUUID(), knowledgeBase: c.req.param("kb"), name: file.name, pages: 3, bytes: content.length, content, status: "queued", progress: 0, stage: "Waiting", error: null, usage: usage(0, 0, "fake/reader"), createdAt: new Date().toISOString(), readyAt: null };
		added.usage.byModel = [];
		sources.set(added.id, added);
		return c.json(shown(added));
	});
	app.get("/v1/knowledge-bases/:kb/sources", (c) => c.json(inBase(c.req.param("kb")).map(shown)));
	app.get("/v1/knowledge-bases/:kb/sources/:id", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		return found ? c.json(shown(found)) : c.json(missing(c.req.param("id")), 404);
	});
	app.post("/v1/knowledge-bases/:kb/sources/:id/retry", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		if (found.status === "failed") Object.assign(found, { status: "queued", stage: "Waiting", error: null });
		return c.json(shown(found));
	});
	app.delete("/v1/knowledge-bases/:kb/sources/:id", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		sources.delete(found.id);
		return c.json({ usage: found.usage });
	});
	app.delete("/v1/knowledge-bases/:kb", (c) => {
		for (const found of inBase(c.req.param("kb"))) sources.delete(found.id);
		fake.removed.push(c.req.param("kb"));
		return c.json({ ok: true });
	});
	app.get("/v1/knowledge-bases/:kb/sources/:id/pages", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		const from = Number(c.req.query("from") ?? 1);
		const to = Number(c.req.query("to") ?? from);
		if (from > found.pages) return c.json(error("not_found", `${found.name} has no page ${from}.`), 404);
		return c.json(Array.from({ length: Math.min(to, found.pages) - from + 1 }, (_, index) => ({ sourceId: found.id, sourceName: found.name, page: from + index, text: `Page ${from + index} of ${found.name}.`, reading: "text", width: 595, height: 842 })));
	});
	app.get("/v1/knowledge-bases/:kb/sources/:id/pages/:page/image", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found || Number(c.req.param("page")) > found.pages) return c.json(missing(c.req.param("id")), 404);
		// The first bytes of a JPEG: enough for a test to know it is the picture.
		return c.body(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, Number(c.req.param("page"))]), 200, { "Content-Type": "image/jpeg" });
	});
	app.get("/v1/knowledge-bases/:kb/sources/:id/pages/:page/highlight", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		return c.json({ highlight: c.req.query("quote") ? [{ x: 0.1, y: 0.2, w: 0.5, h: 0.03 }] : [] });
	});
	app.post("/v1/knowledge-bases/:kb/search", async (c) => {
		const { query } = await c.req.json<{ query: string }>();
		fake.searches.push({ knowledgeBase: c.req.param("kb"), query });
		const ready = inBase(c.req.param("kb")).filter((found) => found.status === "ready");
		const passages = ready.map((found) => ({ id: `c-${found.id}`, sourceId: found.id, sourceName: found.name, page: 2, text: `A passage of ${found.name} about: ${query}` }));
		return c.json({ context: { passages, tokens: 40 * passages.length, budget: 8000, partial: false, partialReason: null }, usage: ready.length ? usage(SEARCH_COST, 2, "fake/embedder") : usage(0, 0, "fake/embedder"), ms: 12 });
	});
	app.post("/v1/knowledge-bases/:kb/runs", async (c) => {
		const knowledgeBase = c.req.param("kb");
		const { question, key, answerModel } = await c.req.json<{ question: string; key: string; answerModel?: string }>();
		const existing = [...runs.values()].find((run) => run.knowledgeBase === knowledgeBase && run.key === key);
		if (existing && existing.question !== question) return c.json(error("conflict", `The key ${key} was used before with another question.`), 409);
		const run = existing ?? newRun(knowledgeBase, key, question, answerModel ?? null);
		return c.json(snapshot(run), 202);
	});
	app.get("/v1/runs/:id", (c) => {
		const run = runs.get(c.req.param("id"));
		return run ? c.json(snapshot(run)) : c.json(error("not_found", "No such run."), 404);
	});
	app.get("/v1/runs/:id/events", (c) => {
		const run = runs.get(c.req.param("id"));
		if (!run) return c.json(error("not_found", "No such run."), 404);
		const after = Number(c.req.query("after") ?? 0);
		const text = run.result.answer.text;
		const events = [
			{ type: "step", step: { id: "step-1", name: "Answer", status: "running", ms: null, promptTokens: 0, completionTokens: 0, usd: 0, summary: "" } },
			...(run.result.answer.found ? [{ type: "draft", text: text.slice(0, Math.ceil(text.length / 2)) }, { type: "draft", text }, { type: "checked", answer: { ...run.result.answer, verification: null } }] : []),
			{ type: "final", result: run.result },
		].map((event, index) => ({ ...event, seq: index + 1, at: new Date().toISOString() }));
		return streamSSE(c, async (stream) => {
			for (const event of events.filter((event) => event.seq > after)) await stream.writeSSE({ id: String(event.seq), event: event.type, data: JSON.stringify(event) });
			await stream.writeSSE({ event: "end", data: "{}" });
		});
	});

	function newRun(knowledgeBase: string, key: string, question: string, answerModel: string | null): FakeRun {
		fake.asks.push({ knowledgeBase, question, key, answerModel });
		const [first] = inBase(knowledgeBase).filter((found) => found.status === "ready");
		const cited = first ? [{ sourceId: first.id, sourceName: first.name, page: 2, quote: "the exact words of the page", valid: true, evidence: "text" as const }] : [];
		const found: Answer = { found: Boolean(first), text: first ? `The answer to "${question}" is on page 2.` : "The sources do not contain an answer.", claims: first ? [{ text: "It is on page 2.", citations: cited }] : [], missing: first ? [] : [question], keyPages: first ? [{ sourceId: first.id, sourceName: first.name, page: 2 }] : null, verification: first ? { verdict: "same", model: "fake/verifier", where: "", revisedFrom: null } : null, errors: [] };
		const answer = { ...found, ...fake.answer?.(question) };
		const run: FakeRun = { id: crypto.randomUUID(), knowledgeBase, key, question, answerModel, result: { answer, profile: { id: FAKE_PROFILE, hash: "0000", departures: [] }, execution: "complete", partialReason: null, usage: first ? usage(ANSWER_COST, 5, "fake/answerer") : usage(0, 0, "fake/answerer"), ms: 40 } };
		runs.set(run.id, run);
		return run;
	}
	const snapshot = (run: FakeRun) => ({ id: run.id, knowledgeBase: run.knowledgeBase, key: run.key, question: run.question, status: "done", lastSeq: run.result.answer.found ? 5 : 2, usage: run.result.usage, result: run.result, error: null, createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() });

	const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
	await new Promise<void>((resolve) => server.once("listening", () => resolve()));
	fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
	return fake;
}
