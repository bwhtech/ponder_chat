/**
 * Attached files as a model call reads them (file-context.ts), on a stand-in for the
 * files store: what is read, and what is only named.
 */
import { assert, describe, it } from "@effect/vitest";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { resolveFileParts } from "./file-context.ts";
import * as Files from "./files.ts";
import { parseDeferredFileUrl } from "./workflow/deferred-files.ts";

const MB = 1024 * 1024;
/** Every id is a PDF of `size` bytes, and each metadata/byte lookup is counted. */
const store = (size: number) => {
	const metaIds: string[] = [];
	const byteLoads: string[] = [];
	const files = Files.Files.of({
		migrate: Effect.void,
		save: () => Effect.die("not used"),
		store: () => Effect.die("not used"),
		load: () => Effect.die("load should not be used by resolveFileParts"),
		loadMetaMany: (ids, owner) =>
			Effect.sync(() => {
				metaIds.push(...ids);
				return new Map(ids.map((id): [string, Files.FileMeta] => [id, { id, owner, name: `${id}.pdf`, media_type: "application/pdf", size, text: null }]));
			}),
		loadBytes: (id) =>
			Effect.sync(() => {
				byteLoads.push(id);
				return Option.some(Buffer.alloc(size));
			}),
		pendingPdfText: () => Effect.succeed(Option.none()),
		pdfText: () => Effect.succeed(""),
	});
	return { files, metaIds, byteLoads };
};
const pdf = (url: string) => ({ type: "file" as const, url, mediaType: "application/pdf", filename: "doc.pdf" });
const message = (...parts: UIMessage["parts"]): UIMessage => ({ id: "u1", role: "user", parts });
const kinds = (messages: UIMessage[]) => messages.flatMap((one) => one.parts.map((part) => (part.type === "file" ? (part.url.startsWith("data:") ? "data" : "link") : "text")));

describe("resolveFileParts", () => {
	it.effect("a link to a file outside Ponder is named, never fetched", () =>
		Effect.gen(function* () {
			const { files, metaIds, byteLoads } = store(10);
			const [resolved] = yield* resolveFileParts([message(pdf("https://example.com/huge.pdf"))], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			assert.deepStrictEqual(kinds([resolved!]), ["text"]);
			assert.match(resolved!.parts[0]!.type === "text" ? resolved!.parts[0]!.text : "", /linked from outside Ponder/);
			assert.lengthOf(metaIds, 0);
			assert.lengthOf(byteLoads, 0);
		}),
	);

	it.effect("the same large file linked many times: data up to the call's budget, at most 40 eligible links, and one deduplicated blob fetch", () =>
		Effect.gen(function* () {
			const { files, metaIds, byteLoads } = store(10 * MB);
			const links = Array.from({ length: 100 }, () => pdf("/api/files/big"));
			const [resolved] = yield* resolveFileParts([message(...links)], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			// 30 MB of data: three 10 MB files. Each is named, with its data or a note.
			assert.strictEqual(kinds([resolved!]).filter((kind) => kind === "data").length, 3);
			assert.lengthOf(metaIds, 40);
			assert.deepStrictEqual(byteLoads, ["big"]);
		}),
	);

	it.effect("data the model wrote stays as it is", () =>
		Effect.gen(function* () {
			const { files, metaIds, byteLoads } = store(10);
			const reply: UIMessage = { id: "a1", role: "assistant", parts: [{ type: "file", url: "data:image/png;base64,AAAA", mediaType: "image/png" }] };
			const resolved = yield* resolveFileParts([reply], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			assert.deepStrictEqual(resolved, [reply]);
			assert.lengthOf(metaIds, 0);
			assert.lengthOf(byteLoads, 0);
		}),
	);

	it.effect("metadata-first skips downloading bytes for spreadsheets, cached PDFs, and deferred binary files", () =>
		Effect.gen(function* () {
			const byteFetches: string[] = [];
			const metaById = new Map<string, Files.FileMeta>([
				["sheet", { id: "sheet", owner: "owner", name: "sales.xlsx", media_type: Files.SPREADSHEET_TYPES.xlsx, size: 5 * MB, text: null }],
				["cached-pdf", { id: "cached-pdf", owner: "owner", name: "report.pdf", media_type: "application/pdf", size: 8 * MB, text: "Quarterly revenue grew 20%." }],
				["img1", { id: "img1", owner: "owner", name: "chart.png", media_type: "image/png", size: 20 * MB, text: null }],
				["img2", { id: "img2", owner: "owner", name: "photo.png", media_type: "image/png", size: 20 * MB, text: null }],
				["notes", { id: "notes", owner: "owner", name: "notes.txt", media_type: "text/plain", size: 12, text: null }],
			]);
			const files = Files.Files.of({
				migrate: Effect.void,
				save: () => Effect.die("not used"),
				store: () => Effect.die("not used"),
				load: () => Effect.die("load should not be called when loadMetaMany is available"),
				loadMetaMany: (ids) => Effect.succeed(new Map(ids.flatMap((id) => (metaById.has(id) ? [[id, metaById.get(id)!]] : [])))),
				loadBytes: (id) =>
					Effect.sync(() => {
						byteFetches.push(id);
						return id === "notes" ? Option.some(Buffer.from("hello notes!")) : Option.none();
					}),
				pendingPdfText: () => Effect.succeed(Option.none()),
				pdfText: () => Effect.die("pdfText should not run when text is already cached"),
			});
			const messages: UIMessage[] = [
				{
					id: "u1",
					role: "user",
					parts: [{ type: "file", url: "/api/files/img1", mediaType: "image/png", filename: "chart.png" }],
				},
				{
					id: "u2",
					role: "user",
					parts: [
						{ type: "file", url: "/api/files/sheet", mediaType: Files.SPREADSHEET_TYPES.xlsx, filename: "sales.xlsx" },
						{ type: "file", url: "/api/files/cached-pdf", mediaType: "application/pdf", filename: "report.pdf" },
						{ type: "file", url: "/api/files/img2", mediaType: "image/png", filename: "photo.png" },
						{ type: "file", url: "/api/files/notes", mediaType: "text/plain", filename: "notes.txt" },
					],
				},
			];
			const resolved = yield* resolveFileParts(messages, "owner", { pdfAsText: true, deferBinary: true }).pipe(Effect.provideService(Files.Files, files));
			// Only the text file needed its bytes downloaded.
			assert.deepStrictEqual(byteFetches, ["notes"]);
			// Older 20 MB image was dropped by the 30 MB newest-first byte budget without downloading it.
			assert.strictEqual(resolved[0]!.parts[0]!.type, "text");
			assert.match(resolved[0]!.parts[0]!.type === "text" ? resolved[0]!.parts[0]!.text : "", /too large to send together/);
			// Newest 20 MB image is deferred as a ponder-file: link carrying its byte size.
			const deferredPart = resolved[1]!.parts.find((part) => part.type === "file");
			assert.isDefined(deferredPart);
			assert.deepStrictEqual(parseDeferredFileUrl(deferredPart?.type === "file" ? deferredPart.url : undefined), { id: "img2", bytes: 20 * MB });
			// Spreadsheet hint, cached PDF text, and text file contents are all included.
			const allText = resolved[1]!.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
			assert.include(allText, "run_python");
			assert.include(allText, "Quarterly revenue grew 20%.");
			assert.include(allText, "hello notes!");
		}),
	);
});
