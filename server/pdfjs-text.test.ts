/**
 * A PDF's text layer with pdf.js (pdfjs-text.ts), read on this thread, and the worker
 * module that posts it (pdf-text-worker.ts), loaded here with a fake of its thread's
 * `workerData` and `parentPort`. pdf-text.test.ts runs the real worker thread.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pagesPdf, textPdf } from "../e2e/pdfs.ts";
import { readTextLayer } from "./pdfjs-text.ts";

const FIRST = "The quick brown fox jumps over the lazy dog, twice.";
const SECOND = "Pack my box with five dozen liquor jugs, and then rest.";
const bytes = (buffer: Buffer) => new Uint8Array(buffer);

const thread = vi.hoisted(() => ({ workerData: undefined as unknown, posted: [] as unknown[] }));
vi.mock("node:worker_threads", () => ({
	get workerData() {
		return thread.workerData;
	},
	parentPort: { postMessage: (message: unknown) => void thread.posted.push(message) },
}));

describe("readTextLayer", () => {
	it("reads the text of each page", async () => {
		expect(await readTextLayer(bytes(textPdf([FIRST, SECOND])), { maxPages: 10, maxChars: 10_000 })).toEqual({ pages: [FIRST, SECOND] });
	});

	it("gives no pages for a PDF with little or no text", async () => {
		expect(await readTextLayer(bytes(pagesPdf(["0 0 100 100 re f"])), { maxPages: 10, maxChars: 10_000 })).toEqual({ pages: [] });
	});

	it("stops past the limits of pages and of text", async () => {
		expect(await readTextLayer(bytes(textPdf([FIRST, SECOND])), { maxPages: 1, maxChars: 10_000 })).toEqual({ tooLarge: "pages" });
		expect(await readTextLayer(bytes(textPdf([FIRST, SECOND])), { maxPages: 10, maxChars: 20 })).toEqual({ tooLarge: "text" });
	});
});

describe("the worker module", () => {
	afterEach(() => {
		vi.resetModules();
		thread.posted = [];
	});

	it("posts the pages' text", async () => {
		thread.workerData = bytes(textPdf([FIRST, SECOND]));
		await import("./pdf-text-worker.ts");
		expect(thread.posted).toEqual([`--- Page 1 ---\n${FIRST}\n\n--- Page 2 ---\n${SECOND}`]);
	});

	it("refuses anything but the PDF's bytes", async () => {
		thread.workerData = "not a pdf";
		await expect(import("./pdf-text-worker.ts")).rejects.toThrow("The worker needs the PDF's bytes.");
		expect(thread.posted).toEqual([]);
	});
});
