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

const MB = 1024 * 1024;
/** Every id is a PDF of `size` bytes, and each load is counted. */
const store = (size: number) => {
	const loads: string[] = [];
	const files = Files.Files.of({
		migrate: Effect.void,
		save: () => Effect.die("not used"),
		store: () => Effect.die("not used"),
		load: (id) => Effect.sync(() => (loads.push(id), Option.some({ name: `${id}.pdf`, media_type: "application/pdf", data: Buffer.alloc(size), text: null }))),
		pdfText: () => Effect.succeed(""),
	});
	return { files, loads };
};
const pdf = (url: string) => ({ type: "file" as const, url, mediaType: "application/pdf", filename: "doc.pdf" });
const message = (...parts: UIMessage["parts"]): UIMessage => ({ id: "u1", role: "user", parts });
const kinds = (messages: UIMessage[]) => messages.flatMap((one) => one.parts.map((part) => (part.type === "file" ? (part.url.startsWith("data:") ? "data" : "link") : "text")));

describe("resolveFileParts", () => {
	it.effect("a link to a file outside Ponder is named, never fetched", () =>
		Effect.gen(function* () {
			const { files, loads } = store(10);
			const [resolved] = yield* resolveFileParts([message(pdf("https://example.com/huge.pdf"))], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			assert.deepStrictEqual(kinds([resolved!]), ["text"]);
			assert.match(resolved!.parts[0]!.type === "text" ? resolved!.parts[0]!.text : "", /linked from outside Ponder/);
			assert.lengthOf(loads, 0);
		}),
	);

	it.effect("the same large file linked many times: data up to the call's budget, and at most 40 reads", () =>
		Effect.gen(function* () {
			const { files, loads } = store(10 * MB);
			const links = Array.from({ length: 100 }, () => pdf("/api/files/big"));
			const [resolved] = yield* resolveFileParts([message(...links)], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			// 30 MB of data: three 10 MB files. Each is named, with its data or a note.
			assert.strictEqual(kinds([resolved!]).filter((kind) => kind === "data").length, 3);
			assert.lengthOf(loads, 40);
		}),
	);

	it.effect("data the model wrote stays as it is", () =>
		Effect.gen(function* () {
			const { files, loads } = store(10);
			const reply: UIMessage = { id: "a1", role: "assistant", parts: [{ type: "file", url: "data:image/png;base64,AAAA", mediaType: "image/png" }] };
			const resolved = yield* resolveFileParts([reply], "owner", { pdfAsText: false }).pipe(Effect.provideService(Files.Files, files));
			assert.deepStrictEqual(resolved, [reply]);
			assert.lengthOf(loads, 0);
		}),
	);
});
