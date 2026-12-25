import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AddressInfo } from "node:net";
import type { Answer, AnswerResult, Source, SourceStatus, Usage } from "@ragmax/client";

/**
 * A stand-in for the RAG Max server in the tests and the e2e tests: the outside system, so
 * Ponder's real client (@ragmax/client) and its real routes run against it over HTTP. Set
 * RAG_URL to `url` and RAG_API_KEY to `apiKey` before the app's layer is built.
 *
 * It keeps sources in memory and does no reading: a new source is "queued" until the test
 * moves it (`progress`, `settle`). With `auto` (the e2e tests, whose browser runs in another
 * process), it reads each new source by itself: Reading, then Ready about a second later, with
 * the pages that the PDF has. A PDF that holds AUTO_FAIL fails its first reading, and reads on
 * "Try again"; one that holds AUTO_SLOW stays Reading. A question that holds AUTO_NOT_FOUND is
 * not found in the sources. Page images are then a real
 * picture, which a browser can draw. A search gives one passage of each ready source. An ask
 * streams a step, two drafts, the checked answer and a final answer, which `answer` decides; by default it is
 * found, with one citation of the first ready source. The same key gives the same run.
 * Each source, search and ask reports a cost, so the tests can check what Ponder records.
 */
export const SOURCE_COST = 0.004;
export const SEARCH_COST = 0.0002;
export const ANSWER_COST = 0.03;
export const FAKE_PROFILE = "rag-max-test";
/** The API key the fake takes. */
export const FAKE_RAG_KEY = "rag_test_key";
/** With `auto`: a PDF that holds this text fails its first reading. */
export const AUTO_FAIL = "RAGMAX-FAIL";
/** With `auto`: a PDF that holds this text stays Reading, 40% of the way. */
export const AUTO_SLOW = "RAGMAX-SLOW";
/** With `auto`: a question that holds this text is not found in the sources. */
export const AUTO_NOT_FOUND = "RAGMAX-NOT-FOUND";
/** With `auto`: a question that holds this text fails its first ask run with `model_error` and succeeds on retry. */
export const AUTO_RETRY_ASK = "RAGMAX-RETRY-ASK";
/** With `auto`: why the first reading of an AUTO_FAIL PDF failed. */
export const AUTO_FAIL_ERROR = "The fake reader could not read page 2.";

/** A source, and the bytes of its file, to know the same file again. */
type FakeSource = Source & { content: number[] };
type FakeRunError = { code: string; message: string; retryable: boolean };
type FakeRun = {
	id: string;
	knowledgeBase: string;
	key: string;
	question: string;
	answerModel: string | null;
	sources: string[] | null;
	result: AnswerResult | null;
	error: FakeRunError | null;
};

export type FakeRagMax = {
	url: string;
	apiKey: string;
	/** Every source it holds, by id. */
	sources: Map<string, FakeSource>;
	/** The asks it got, in order: a second call with the same key adds none. */
	asks: { knowledgeBase: string; question: string; key: string; answerModel: string | null; sources: string[] | null }[];
	searches: { knowledgeBase: string; query: string; sources: string[] | null }[];
	/** Runs before the route does its work, so a test can make something happen in the middle of a call. */
	hooks: { add?: () => Promise<void>; retry?: () => Promise<void> };
	/** The knowledge bases that were removed, in order. */
	removed: string[];
	/** What an ask answers, in place of the default. */
	answer?: (question: string) => Partial<Answer>;
	/** When set and non-null, the new run settles as failed with this error and is cached under its key. */
	failRun?: (question: string, key: string) => FakeRunError | null;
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

export type FakeRagMaxOptions = {
	/** The port to listen on; any free port by default. */
	port?: number;
	/** Reads each new source by itself, as the real server does (see above). */
	auto?: boolean;
};

/** A grey page of 60 × 80 pixels, as a PNG: the page image in `auto` mode, which a browser draws. */
const PAGE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADwAAABQCAAAAABgoUmPAAAAKklEQVR42u3LMQ0AAAwDoPq3WhMVsWsJ/KQHkWVZlmVZlmVZlmVZluVfecJaN0ASSE6KAAAAAElFTkSuQmCC", "base64");

/** The text a simple PDF draws, line by line: its `(…) Tj` strings. Enough for the PDFs that the e2e tests make. */
function pdfText(content: number[]) {
	const text = Buffer.from(content).toString("latin1");
	return [...text.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((match) => match[1].replace(/\\(.)/g, "$1")).join("\n");
}

/** How many pages a PDF has: its page objects, as a PDF writes them. */
function pageCount(content: number[]) {
	const text = Buffer.from(content).toString("latin1");
	return Math.max(1, text.match(/\/Type\s*\/Page(?!s)/g)?.length ?? 1);
}

export async function startFakeRagMax(options: FakeRagMaxOptions = {}): Promise<FakeRagMax> {
	const sources = new Map<string, FakeSource>();
	const runs = new Map<string, FakeRun>();
	const fake: FakeRagMax = {
		url: "",
		apiKey: FAKE_RAG_KEY,
		sources,
		asks: [],
		searches: [],
		hooks: {},
		removed: [],
		down: false,
		progress: (sourceId, fraction, stage) => Object.assign(sources.get(sourceId)!, { status: "reading" satisfies SourceStatus, progress: fraction, stage }),
		settle: (sourceId, status, error) => {
			const source = sources.get(sourceId)!;
			// A second reading costs again: the usage is the total so far.
			const calls = source.usage.calls + 2;
			Object.assign(source, {
				status,
				progress: status === "ready" ? 1 : source.progress,
				stage: null,
				error: error ?? null,
				usage: usage(SOURCE_COST * (calls / 2), calls, "fake/reader"),
				readyAt: status === "ready" ? new Date().toISOString() : null,
			});
		},
		close: async () => undefined,
	};
	const shown = ({ content: _content, ...source }: FakeSource): Source => source;
	/** How many times each source was read, in `auto` mode. */
	const readings = new Map<string, number>();
	/** Reads a source by itself, as RAG Max does: Reading, then Ready or Failed. A source removed meanwhile is left alone. */
	const read = (sourceId: string) => {
		const attempt = (readings.get(sourceId) ?? 0) + 1;
		readings.set(sourceId, attempt);
		const text = Buffer.from(sources.get(sourceId)?.content ?? []).toString("latin1");
		const later = (ms: number, step: () => void) => setTimeout(() => sources.has(sourceId) && step(), ms);
		later(200, () => fake.progress(sourceId, 0.4, "Reading pages"));
		if (text.includes(AUTO_SLOW)) return;
		later(500, () => fake.progress(sourceId, 0.8, "Building the search index"));
		later(900, () => (text.includes(AUTO_FAIL) && attempt === 1 ? fake.settle(sourceId, "failed", AUTO_FAIL_ERROR) : fake.settle(sourceId, "ready")));
	};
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
		await fake.hooks.add?.();
		const file = (await c.req.formData()).get("file");
		if (!(file instanceof File)) return c.json(error("invalid", "Send the PDF as the form field `file`."), 400);
		const content = [...new Uint8Array(await file.arrayBuffer())];
		const start = Buffer.from(content.slice(0, 1024));
		// Word and Excel files are zip files, which start with "PK".
		if (!start.includes("%PDF-") && !start.subarray(0, 2).equals(Buffer.from("PK")))
			return c.json(error("invalid", `${file.name} is not a PDF, Word (.docx) or Excel (.xlsx) file.`), 400);
		// The same file twice in one knowledge base is one source.
		const same = inBase(c.req.param("kb")).find((other) => other.content.length === content.length && other.content.every((byte, index) => byte === content[index]));
		if (same) return c.json(shown(same));
		const added: FakeSource = {
			id: crypto.randomUUID(),
			knowledgeBase: c.req.param("kb"),
			name: file.name,
			pages: options.auto ? pageCount(content) : 3,
			bytes: content.length,
			content,
			status: "queued",
			progress: 0,
			stage: "Waiting",
			error: null,
			usage: usage(0, 0, "fake/reader"),
			createdAt: new Date().toISOString(),
			readyAt: null,
		};
		added.usage.byModel = [];
		sources.set(added.id, added);
		if (options.auto) read(added.id);
		return c.json(shown(added));
	});
	app.get("/v1/knowledge-bases/:kb/sources", (c) => c.json(inBase(c.req.param("kb")).map(shown)));
	app.get("/v1/knowledge-bases/:kb/sources/:id", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		return found ? c.json(shown(found)) : c.json(missing(c.req.param("id")), 404);
	});
	app.post("/v1/knowledge-bases/:kb/sources/:id/retry", async (c) => {
		await fake.hooks.retry?.();
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		if (found.status === "failed") {
			Object.assign(found, { status: "queued", stage: "Waiting", error: null });
			if (options.auto) read(found.id);
		}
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
		return c.json(
			Array.from({ length: Math.min(to, found.pages) - from + 1 }, (_, index) => ({
				sourceId: found.id,
				sourceName: found.name,
				page: from + index,
				text: `Page ${from + index} of ${found.name}.`,
				reading: "text",
				width: 595,
				height: 842,
			})),
		);
	});
	app.get("/v1/knowledge-bases/:kb/sources/:id/pages/:page/image", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found || Number(c.req.param("page")) > found.pages) return c.json(missing(c.req.param("id")), 404);
		if (options.auto) return c.body(new Uint8Array(PAGE_PNG), 200, { "Content-Type": "image/png" });
		// The first bytes of a JPEG: enough for a test to know it is the picture.
		return c.body(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, Number(c.req.param("page"))]), 200, { "Content-Type": "image/jpeg" });
	});
	app.get("/v1/knowledge-bases/:kb/sources/:id/pages/:page/highlight", (c) => {
		const found = source(c.req.param("kb"), c.req.param("id"));
		if (!found) return c.json(missing(c.req.param("id")), 404);
		return c.json({ highlight: c.req.query("quote") ? [{ x: 0.1, y: 0.2, w: 0.5, h: 0.03 }] : [] });
	});
	app.post("/v1/knowledge-bases/:kb/search", async (c) => {
		const { query, sources: only } = await c.req.json<{ query: string; sources?: string[] }>();
		fake.searches.push({ knowledgeBase: c.req.param("kb"), query, sources: only ?? null });
		const ready = inBase(c.req.param("kb")).filter((found) => found.status === "ready" && (!only || only.includes(found.id)));
		// With `auto`, a passage carries the source's own text, as a real search would.
		const passages = ready.map((found) => ({
			id: `c-${found.id}`,
			sourceId: found.id,
			sourceName: found.name,
			page: Math.min(2, found.pages),
			text: [`A passage of ${found.name} about: ${query}`, options.auto ? pdfText(found.content) : ""].filter(Boolean).join("\n"),
		}));
		return c.json({
			context: { passages, tokens: 40 * passages.length, budget: 8000, partial: false, partialReason: null },
			usage: ready.length ? usage(SEARCH_COST, 2, "fake/embedder") : usage(0, 0, "fake/embedder"),
			ms: 12,
		});
	});
	app.post("/v1/knowledge-bases/:kb/runs", async (c) => {
		const knowledgeBase = c.req.param("kb");
		const { question, key, answerModel, sources: only } = await c.req.json<{ question: string; key: string; answerModel?: string; sources?: string[] }>();
		const existing = [...runs.values()].find((run) => run.knowledgeBase === knowledgeBase && run.key === key);
		// As the real server: the same key with other input is a conflict, never a second answer.
		if (existing && (existing.question !== question || JSON.stringify(existing.sources) !== JSON.stringify(only ?? null)))
			return c.json(error("conflict", `The key ${key} was used before with another question.`), 409);
		const run = existing ?? newRun(knowledgeBase, key, question, answerModel ?? null, only ?? null);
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
		const events = run.error
			? [
					{ type: "step", step: { id: "step-1", name: "Answer", status: "failed", ms: 20, promptTokens: 0, completionTokens: 0, usd: 0, summary: run.error.message } },
					{ type: "failed", error: run.error },
				]
			: [
					{ type: "step", step: { id: "step-1", name: "Answer", status: "running", ms: null, promptTokens: 0, completionTokens: 0, usd: 0, summary: "" } },
					...(run.result!.answer.found
						? [
								{ type: "draft", text: run.result!.answer.text.slice(0, Math.ceil(run.result!.answer.text.length / 2)) },
								{ type: "draft", text: run.result!.answer.text },
								{ type: "checked", answer: { ...run.result!.answer, verification: null } },
							]
						: []),
					{ type: "final", result: run.result! },
				];
		const numbered = events.map((event, index) => ({ ...event, seq: index + 1, at: new Date().toISOString() }));
		return streamSSE(c, async (stream) => {
			for (const event of numbered.filter((event) => event.seq > after)) await stream.writeSSE({ id: String(event.seq), event: event.type, data: JSON.stringify(event) });
			await stream.writeSSE({ event: "end", data: "{}" });
		});
	});

	function newRun(knowledgeBase: string, key: string, question: string, answerModel: string | null, only: string[] | null): FakeRun {
		fake.asks.push({ knowledgeBase, question, key, answerModel, sources: only });
		const failure =
			fake.failRun?.(question, key) ??
			(options.auto && question.includes(AUTO_RETRY_ASK) && !key.includes(":retry-") ? { code: "model_error", message: "The model did not return JSON.", retryable: true } : null);
		if (failure) {
			const run: FakeRun = { id: crypto.randomUUID(), knowledgeBase, key, question, answerModel, sources: only, result: null, error: failure };
			runs.set(run.id, run);
			return run;
		}
		const [first] =
			options.auto && question.includes(AUTO_NOT_FOUND) ? [] : inBase(knowledgeBase).filter((found) => found.status === "ready" && (!only || only.includes(found.id)));
		const page = Math.min(2, first?.pages ?? 2);
		const cited = first ? [{ sourceId: first.id, sourceName: first.name, page, quote: "the exact words of the page", valid: true, evidence: "text" as const }] : [];
		const found: Answer = {
			found: Boolean(first),
			text: first ? `The answer to "${question}" is on page ${page}.` : "The sources do not contain an answer.",
			claims: first ? [{ text: `It is on page ${page}.`, citations: cited }] : [],
			missing: first ? [] : [question],
			keyPages: first ? [{ sourceId: first.id, sourceName: first.name, page }] : null,
			verification: first ? { verdict: "same", model: "fake/verifier", where: "", revisedFrom: null } : null,
			errors: [],
		};
		const answer = { ...found, ...fake.answer?.(question) };
		const run: FakeRun = {
			id: crypto.randomUUID(),
			knowledgeBase,
			key,
			question,
			answerModel,
			sources: only,
			result: {
				answer,
				profile: { id: FAKE_PROFILE, hash: "0000", departures: [] },
				execution: "complete",
				partialReason: null,
				usage: first ? usage(ANSWER_COST, 5, "fake/answerer") : usage(0, 0, "fake/answerer"),
				ms: 40,
			},
			error: null,
		};
		runs.set(run.id, run);
		return run;
	}
	const snapshot = (run: FakeRun) => ({
		id: run.id,
		knowledgeBase: run.knowledgeBase,
		key: run.key,
		question: run.question,
		status: run.error ? "failed" : "done",
		lastSeq: run.error ? 2 : run.result!.answer.found ? 5 : 2,
		usage: run.result?.usage ?? usage(0, 0, "fake/answerer"),
		result: run.result,
		error: run.error,
		createdAt: new Date().toISOString(),
		finishedAt: new Date().toISOString(),
	});

	const server = serve({ fetch: app.fetch, port: options.port ?? 0, hostname: "127.0.0.1" });
	await new Promise<void>((resolve) => server.once("listening", () => resolve()));
	fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
	return fake;
}
