import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Files from "./files.ts";
import { SPREADSHEET_TYPES, TEXT_TYPES, URL_PREFIX, type FileMeta, type LoadedFile } from "./files.ts";
import * as Tracing from "./tracing/Tracing.ts";
import { deferredFileUrl } from "./workflow/deferred-files.ts";

/**
 * Attached files as the model reads them. Messages carry only links (files.ts); before
 * each model call these are swapped for content: images and PDFs as file data (or
 * deferred ponder-file: links resolved inside model-attempt.ts so durable workflow state
 * never stores multi-MB base64 blobs), text files as text. A model that can't read PDFs
 * gets the PDF's text, read once on this server, while admins leave that setting on.
 *
 * Metadata is read in one Postgres query first so spreadsheets, cached PDFs and deferred
 * binary files never download their blobs from R2/S3. Any files whose bytes are actually
 * needed are fetched in parallel, then deterministic newest-first budgets are applied.
 */
const MAX_FILE_CHARS = 200_000;
/** All file text in one call. About 75,000 tokens. */
const MAX_CALL_CHARS = 300_000;
/** With less room than this left, a file is named but not included. */
const MIN_FILE_CHARS = 2_000;
/** All images and PDFs sent as they are in one call, before base64. */
const MAX_CALL_BYTES = 30 * 1024 * 1024;
/** The most files read for one call; the rest are named only. */
const MAX_CALL_FILES = 40;
const FETCH_CONCURRENCY = 6;
const SPREADSHEET_MIME_SET = new Set(Object.values(SPREADSHEET_TYPES));

type FilePart = Extract<UIMessage["parts"][number], { type: "file" }>;
type Options = {
	pdfAsText: boolean;
	/** Keep binary image/PDF parts as lightweight ponder-file: links to be resolved inside model-attempt.ts. */
	deferBinary?: boolean;
};
type Parts = UIMessage["parts"];

/** The messages with their file links swapped for content. No span and no work when there are no files. */
export const resolveFileParts = (messages: UIMessage[], owner: string, options: Options) => {
	const files = messages.reduce((count, message) => count + message.parts.filter(isFileLink).length, 0);
	return files ? resolveFiles(messages, owner, options, files) : Effect.succeed(messages);
};

const resolveFiles = Effect.fn("file_context.resolve")(function* (messages: UIMessage[], owner: string, options: Options, files: number) {
	yield* Tracing.annotate({ "ponder.files": files, "ponder.pdf_as_text": options.pdfAsText });
	const service = yield* Files.Files;
	const preloaded = service.loadMetaMany && service.loadBytes ? yield* preloadNeeded(service, messages, owner, options) : undefined;
	const context = new FileContext(service, owner, options, preloaded);
	// Newest message first, so the budget goes to the files the person attached last.
	const resolved: UIMessage[] = [];
	for (const message of [...messages].reverse()) resolved.unshift(yield* context.resolveMessage(message));
	return resolved;
});

type Preloaded = {
	meta: Map<string, FileMeta>;
	bytes: Map<string, Buffer>;
	pdfTexts: Map<string, string>;
};

/**
 * Loads metadata in one query, awaits any in-flight PDF extractions, and fetches in
 * parallel only the files whose bytes are actually needed for this call.
 */
const preloadNeeded = Effect.fnUntraced(function* (files: Files.Files["Service"], messages: UIMessage[], owner: string, options: Options) {
	const eligibleIds = collectEligibleIds(messages);
	const meta = yield* files.loadMetaMany!(eligibleIds, owner);
	const pdfTexts = new Map<string, string>();
	const needBytes = new Set<string>();

	// Check any in-flight PDF extractions first so we avoid downloading R2 bytes unnecessarily.
	const pendingIds: string[] = [];
	for (const [id, item] of meta) {
		if (item.media_type === "application/pdf" && options.pdfAsText && item.text === null && files.pendingPdfText) {
			pendingIds.push(id);
		}
	}
	if (pendingIds.length) {
		const pending = yield* Effect.forEach(pendingIds, (id) => Effect.map(files.pendingPdfText!(id), (text) => [id, text] as const), { concurrency: FETCH_CONCURRENCY });
		for (const [id, text] of pending) {
			if (Option.isSome(text)) pdfTexts.set(id, text.value);
		}
	}

	// Decide which unique files actually need binary bytes fetched from R2/bytea.
	let binaryRoom = MAX_CALL_BYTES;
	for (const id of eligibleIds) {
		const item = meta.get(id);
		if (!item) continue;
		if (SPREADSHEET_MIME_SET.has(item.media_type)) continue;
		if (TEXT_TYPES.has(item.media_type)) {
			needBytes.add(id);
			continue;
		}
		if (item.media_type === "application/pdf" && options.pdfAsText) {
			const cached = pdfTexts.has(id) ? pdfTexts.get(id)! : item.text;
			if (cached !== null) {
				if (cached.length > 0) continue;
				// Scan with empty text falls through to binary PDF handling.
			} else {
				needBytes.add(id);
				continue;
			}
		}
		if (options.deferBinary) continue;
		if (item.size <= binaryRoom) {
			binaryRoom -= item.size;
			needBytes.add(id);
		}
	}

	const bytes = new Map<string, Buffer>();
	if (needBytes.size) {
		const fetched = yield* Effect.forEach([...needBytes], (id) => Effect.map(files.loadBytes!(id, owner), (data) => [id, data] as const), { concurrency: FETCH_CONCURRENCY });
		for (const [id, data] of fetched) {
			if (Option.isSome(data)) bytes.set(id, data.value);
		}
	}

	// Extract any PDFs whose text was not yet cached, now that their bytes are loaded.
	const unextractedPdfs = [...needBytes].filter((id) => {
		const item = meta.get(id);
		return item?.media_type === "application/pdf" && options.pdfAsText && item.text === null && !pdfTexts.has(id) && bytes.has(id);
	});
	if (unextractedPdfs.length) {
		const extracted = yield* Effect.forEach(unextractedPdfs, (id) => Effect.map(files.pdfText(id, { data: bytes.get(id)!, text: null }), (text) => [id, text] as const), {
			concurrency: FETCH_CONCURRENCY,
		});
		for (const [id, text] of extracted) pdfTexts.set(id, text);
	}

	return { meta, bytes, pdfTexts } satisfies Preloaded;
});

/** File IDs in newest-first traversal order, capped at MAX_CALL_FILES link occurrences. */
function collectEligibleIds(messages: UIMessage[]): string[] {
	const ids: string[] = [];
	for (const message of [...messages].reverse()) {
		for (const part of message.parts) {
			if (!isFileLink(part) || !part.url.startsWith(URL_PREFIX)) continue;
			if (ids.length >= MAX_CALL_FILES) return ids;
			ids.push(part.url.slice(URL_PREFIX.length));
		}
	}
	return ids;
}

class FileContext {
	private room = MAX_CALL_CHARS;
	private bytes = MAX_CALL_BYTES;
	private reads = MAX_CALL_FILES;

	constructor(
		private files: Files.Files["Service"],
		private owner: string,
		private options: Options,
		private preloaded?: Preloaded,
	) {}

	resolveMessage(message: UIMessage) {
		return Effect.gen({ self: this }, function* () {
			if (!message.parts.some(isFileLink)) return message;
			const parts: Parts = [];
			for (const part of message.parts) {
				if (!isFileLink(part)) parts.push(part);
				else if (part.url.startsWith(URL_PREFIX)) parts.push(...(yield* this.resolvePart(part)));
				else parts.push(text(`[A file linked from outside Ponder, "${part.filename ?? "file"}", is not read.]`));
			}
			return { ...message, parts };
		});
	}

	private resolvePart(part: FilePart) {
		return Effect.gen({ self: this }, function* () {
			const id = part.url.slice(URL_PREFIX.length);
			if (this.reads <= 0)
				return [text(`The person attached "${part.filename ?? "file"}" (file id ${id}). It is not included here: this chat has too many files to send together.`)] as Parts;
			this.reads--;
			if (this.preloaded) return this.resolvePreloaded(part, id, this.preloaded);
			return yield* this.resolveLegacy(part, id);
		});
	}

	private resolvePreloaded(part: FilePart, id: string, preloaded: Preloaded): Parts {
		const meta = preloaded.meta.get(id);
		if (!meta) return [text(`[The attached file "${part.filename ?? "file"}" is no longer available.]`)];
		const attached = `The person attached "${meta.name}" (${meta.media_type}, file id ${id}).`;

		if (SPREADSHEET_MIME_SET.has(meta.media_type)) {
			return [text(`${attached} It is a spreadsheet: read it with run_python, passing this file id as an input.`)];
		}
		if (TEXT_TYPES.has(meta.media_type)) {
			const data = preloaded.bytes.get(id);
			if (!data) return [text(`[The attached file "${part.filename ?? "file"}" is no longer available.]`)];
			return [this.textOf(attached, "Its contents", data.toString("utf8"))];
		}
		if (meta.media_type === "application/pdf" && this.options.pdfAsText) {
			const pdf = preloaded.pdfTexts.has(id) ? preloaded.pdfTexts.get(id)! : meta.text;
			// A scan has no text: the model gets the PDF, and OpenRouter's parser reads it.
			if (pdf) return [this.textOf(attached, "Its text, read from the PDF", pdf)];
		}
		if (meta.size > this.bytes) {
			return [text(`${attached} It is not included here: the files in this chat are too large to send together. If you need it, ask the person to attach it again in a new chat.`)];
		}
		if (this.options.deferBinary) {
			this.bytes -= meta.size;
			return [text(attached), { ...part, mediaType: meta.media_type, filename: meta.name, url: deferredFileUrl(id, meta.size) }];
		}
		const data = preloaded.bytes.get(id);
		if (!data) return [text(`[The attached file "${part.filename ?? "file"}" is no longer available.]`)];
		this.bytes -= data.length;
		return [text(attached), { ...part, url: dataUrlOf(meta.media_type, data) }];
	}

	private resolveLegacy(part: FilePart, id: string) {
		return Effect.gen({ self: this }, function* () {
			const found = yield* this.files.load(id, this.owner);
			if (Option.isNone(found)) return [text(`[The attached file "${part.filename ?? "file"}" is no longer available.]`)] as Parts;
			const file = found.value;
			const attached = `The person attached "${file.name}" (${file.media_type}, file id ${id}).`;

			if (SPREADSHEET_MIME_SET.has(file.media_type)) {
				return [text(`${attached} It is a spreadsheet: read it with run_python, passing this file id as an input.`)] as Parts;
			}
			if (TEXT_TYPES.has(file.media_type)) return [this.textOf(attached, "Its contents", file.data.toString("utf8"))] as Parts;
			if (file.media_type === "application/pdf" && this.options.pdfAsText) {
				const pdf = yield* this.files.pdfText(id, file);
				// A scan has no text: the model gets the PDF, and OpenRouter's parser reads it.
				if (pdf) return [this.textOf(attached, "Its text, read from the PDF", pdf)] as Parts;
			}
			if (file.data.length > this.bytes) {
				return [
					text(`${attached} It is not included here: the files in this chat are too large to send together. If you need it, ask the person to attach it again in a new chat.`),
				] as Parts;
			}
			this.bytes -= file.data.length;
			if (this.options.deferBinary) {
				return [text(attached), { ...part, mediaType: file.media_type, filename: file.name, url: deferredFileUrl(id, file.data.length) }] as Parts;
			}
			return [text(attached), { ...part, url: dataUrl(file) }] as Parts;
		});
	}

	/** The text in a fence, cut to the room left. */
	private textOf(attached: string, label: string, content: string) {
		const limit = Math.min(MAX_FILE_CHARS, this.room);
		if (limit < MIN_FILE_CHARS) {
			return text(`${attached} It is not included here: the files in this chat are too long to send together. If you need it, ask the person to attach it again in a new chat.`);
		}
		const cut = content.length > limit;
		const body = cut ? content.slice(0, limit) : content;
		this.room -= body.length;
		return text(`${attached} ${label}${cut ? `, cut to the first ${limit} characters` : ""}:\n\n\`\`\`\n${body}\n\`\`\``);
	}
}

function text(value: string) {
	return { type: "text" as const, text: value };
}

function dataUrl(file: LoadedFile) {
	return dataUrlOf(file.media_type, file.data);
}

function dataUrlOf(mediaType: string, data: Buffer) {
	return `data:${mediaType};base64,${data.toString("base64")}`;
}

/** A file part the server must read or refuse: anything but data the model wrote. */
function isFileLink(part: UIMessage["parts"][number]): part is FilePart {
	return part.type === "file" && !part.url.startsWith("data:");
}
