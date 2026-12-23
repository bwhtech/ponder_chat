import { addEstimates, estimate, type Estimate } from "../compaction/tokens.ts";

/**
 * Lightweight references to binary attached files kept in durable workflow state instead
 * of base64 blobs. Model calls resolve them to bytes right before calling the provider
 * (model-attempt.ts). No Node imports: workflow code (context-guard.ts) imports this too.
 */
export const DEFERRED_FILE_PREFIX = "ponder-file:///api/files/";

const IMAGE_TOKENS = 1_600;
const PDF_BYTES_PER_TOKEN = 12;
const MIN_PDF_TOKENS = 3_000;

export type DeferredFileRef = { id: string; bytes: number };

/** A URL that convertToModelMessages accepts and model-attempt.ts resolves to bytes. */
export function deferredFileUrl(id: string, bytes: number): string {
	return `${DEFERRED_FILE_PREFIX}${encodeURIComponent(id)}?bytes=${Math.max(0, Math.floor(bytes))}`;
}

/** Parses a deferred file URL from a string or URL instance, or undefined for any other link. */
export function parseDeferredFileUrl(value: unknown): DeferredFileRef | undefined {
	const href = value instanceof URL ? value.href : typeof value === "string" ? value : undefined;
	if (!href || !href.startsWith(DEFERRED_FILE_PREFIX)) return undefined;
	const rest = href.slice(DEFERRED_FILE_PREFIX.length);
	const query = rest.indexOf("?");
	const rawId = query === -1 ? rest : rest.slice(0, query);
	if (!rawId) return undefined;
	let id: string;
	try {
		id = decodeURIComponent(rawId);
	} catch {
		return undefined;
	}
	const params = query === -1 ? "" : rest.slice(query + 1);
	const match = /(?:^|&)bytes=(\d+)/.exec(params);
	return { id, bytes: match ? Number(match[1]) : 0 };
}

/** Extracts a deferred file reference from a model message file part's `data` field. */
export function deferredRefOfPart(part: unknown): DeferredFileRef | undefined {
	if (!part || typeof part !== "object") return undefined;
	const item = part as { type?: unknown; data?: unknown; url?: unknown; image?: unknown };
	if (item.type !== "file" && item.type !== "image") return undefined;
	const nested = item.data && typeof item.data === "object" && !(item.data instanceof Uint8Array) ? (item.data as { url?: unknown; data?: unknown }) : undefined;
	for (const candidate of [item.data, nested?.url, nested?.data, item.url, item.image]) {
		const ref = parseDeferredFileUrl(candidate);
		if (ref) return ref;
	}
	return undefined;
}

/** Estimated media tokens for deferred file links inside messages, matching compaction/tokens.ts. */
export function deferredMediaTokens(value: unknown): number {
	if (!Array.isArray(value)) return 0;
	let media = 0;
	for (const message of value) {
		if (!message || typeof message !== "object") continue;
		const content = (message as { content?: unknown; parts?: unknown }).content ?? (message as { parts?: unknown }).parts;
		if (!Array.isArray(content)) continue;
		for (const part of content) {
			const ref = deferredRefOfPart(part);
			if (!ref) continue;
			const mediaType =
				typeof (part as { mediaType?: unknown }).mediaType === "string"
					? (part as { mediaType: string }).mediaType
					: (part as { type?: unknown }).type === "image"
						? "image/*"
						: "";
			media += mediaTokensFor(mediaType, ref.bytes);
		}
	}
	return media;
}

/** Token estimate including media estimates for deferred binary file links. */
export function estimateWithFiles(value: unknown): Estimate {
	const base = estimate(value);
	const deferred = deferredMediaTokens(value);
	return deferred > 0 ? addEstimates(base, { text: 0, media: deferred }) : base;
}

function mediaTokensFor(type: string, bytes: number): number {
	if (type.startsWith("image/")) return IMAGE_TOKENS;
	if (type === "application/pdf") return Math.max(MIN_PDF_TOKENS, Math.ceil(bytes / PDF_BYTES_PER_TOKEN));
	return Math.ceil(bytes / 4);
}
