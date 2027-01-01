/**
 * The fake RAG Max server (fake-rag-max.ts) that the documents tests and the e2e tests run
 * against: its refusals, and its `auto` mode, in which it reads each new PDF by itself.
 * Plain HTTP to the fake: what the e2e tests' browser and Ponder's client see.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { textPdf } from "../../e2e/pdfs.ts";
import { AUTO_FAIL, AUTO_FAIL_ERROR, AUTO_NOT_FOUND, AUTO_SLOW, FAKE_RAG_KEY, startFakeRagMax, type FakeRagMax } from "./fake-rag-max.ts";

type Json = Record<string, unknown>;

function client(fake: FakeRagMax) {
	const call = async (method: string, path: string, body?: BodyInit | Json, key = FAKE_RAG_KEY) => {
		const json = body !== undefined && !(body instanceof FormData);
		const response = await fetch(`${fake.url}${path}`, {
			method,
			headers: { authorization: `Bearer ${key}`, ...(json && { "content-type": "application/json" }) },
			body: json ? JSON.stringify(body) : (body as BodyInit | undefined),
		});
		return response;
	};
	const json = async (response: Response): Promise<Json> => {
		const value: unknown = await response.json();
		if (typeof value !== "object" || value === null) throw new Error("not an object");
		return value as Json;
	};
	const upload = (kb: string, bytes: Buffer, name = "doc.pdf") => {
		const form = new FormData();
		form.set("file", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
		return call("POST", `/v1/knowledge-bases/${kb}/sources`, form);
	};
	return { call, json, upload };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the fake RAG Max", () => {
	let fake: FakeRagMax;
	beforeAll(async () => {
		fake = await startFakeRagMax();
	});
	afterAll(() => fake.close());

	it("refuses a wrong key, a form with no file, a file that is not a PDF, and unknown sources and runs", async () => {
		const { call, json, upload } = client(fake);
		expect((await call("GET", "/v1/knowledge-bases/kb/sources", undefined, "wrong")).status).toBe(401);
		expect((await call("POST", "/v1/knowledge-bases/kb/sources", new FormData())).status).toBe(400);
		const notPdf = await upload("kb", Buffer.from("hello"), "notes.txt");
		expect(notPdf.status).toBe(400);
		expect(await json(notPdf)).toMatchObject({ error: { message: "notes.txt is not a PDF, Word (.docx) or Excel (.xlsx) file." } });
		for (const path of ["/v1/knowledge-bases/kb/sources/nope", "/v1/knowledge-bases/kb/sources/nope/pages", "/v1/knowledge-bases/kb/sources/nope/pages/1/highlight", "/v1/runs/nope", "/v1/runs/nope/events"]) {
			expect((await call("GET", path)).status, path).toBe(404);
		}
		expect((await call("POST", "/v1/knowledge-bases/kb/sources/nope/retry")).status).toBe(404);
		expect((await call("DELETE", "/v1/knowledge-bases/kb/sources/nope")).status).toBe(404);
	});

	it("keeps a source queued until the test moves it, and gives a page past the end as missing", async () => {
		const { call, json, upload } = client(fake);
		const added = await json(await upload("kb2", textPdf(["One page of text that is long enough to read."])));
		expect(added).toMatchObject({ status: "queued", pages: 3 });
		const id = String(added.id);
		expect((await call("GET", `/v1/knowledge-bases/kb2/sources/${id}/pages?from=9`)).status).toBe(404);
		expect((await call("GET", `/v1/knowledge-bases/kb2/sources/${id}/pages/1/image`)).headers.get("content-type")).toBe("image/jpeg");
		expect(await json(await call("GET", `/v1/knowledge-bases/kb2/sources/${id}/pages/1/highlight`))).toEqual({ highlight: [] });
	});

	it("answers 409 for a key used before with another question", async () => {
		const { call } = client(fake);
		expect((await call("POST", "/v1/knowledge-bases/kb3/runs", { question: "First?", key: "k1" })).status).toBe(202);
		expect((await call("POST", "/v1/knowledge-bases/kb3/runs", { question: "Second?", key: "k1" })).status).toBe(409);
	});
});

describe("the fake RAG Max in auto mode", () => {
	let fake: FakeRagMax;
	beforeAll(async () => {
		fake = await startFakeRagMax({ auto: true });
	});
	afterAll(() => fake.close());

	it("reads each new PDF by itself: a usual one gets Ready, a failing one fails once, and a slow one stays Reading", async () => {
		const { call, json, upload } = client(fake);
		const usual = await json(await upload("kb", textPdf(["Pack my box with five dozen (liquor) jugs.", "Second page."])));
		const failing = await json(await upload("kb", textPdf([`${AUTO_FAIL} on this page.`])));
		const slow = await json(await upload("kb", textPdf([`${AUTO_SLOW} reads forever.`])));
		expect(usual.pages).toBe(2);
		await wait(1_100);
		const status = async (id: unknown) => json(await call("GET", `/v1/knowledge-bases/kb/sources/${String(id)}`));
		expect(await status(usual.id)).toMatchObject({ status: "ready", progress: 1 });
		expect(await status(failing.id)).toMatchObject({ status: "failed", error: AUTO_FAIL_ERROR });
		expect(await status(slow.id)).toMatchObject({ status: "reading", progress: 0.4 });

		// "Try again" reads it again, and the second reading works.
		expect(await json(await call("POST", `/v1/knowledge-bases/kb/sources/${String(failing.id)}/retry`))).toMatchObject({ status: "queued" });
		await wait(1_100);
		expect(await status(failing.id)).toMatchObject({ status: "ready" });

		// A page image is a real picture, and a passage carries the PDF's own text.
		const image = await call("GET", `/v1/knowledge-bases/kb/sources/${String(usual.id)}/pages/1/image`);
		expect(image.headers.get("content-type")).toBe("image/png");
		const search = await json(await call("POST", "/v1/knowledge-bases/kb/search", { query: "jugs", sources: [usual.id] }));
		expect(JSON.stringify(search)).toContain("Pack my box with five dozen (liquor) jugs.");

		// A question that holds AUTO_NOT_FOUND is not found.
		const run = await json(await call("POST", "/v1/knowledge-bases/kb/runs", { question: `Where? ${AUTO_NOT_FOUND}`, key: "nf" }));
		expect(run).toMatchObject({ result: { answer: { found: false } } });

		// A source removed while it is read is left alone.
		const removed = await json(await upload("kb", textPdf(["Removed before it is read, with enough text."])));
		expect((await call("DELETE", `/v1/knowledge-bases/kb/sources/${String(removed.id)}`)).status).toBe(200);
		await wait(300);
		expect(fake.sources.has(String(removed.id))).toBe(false);
	}, 10_000);
});
