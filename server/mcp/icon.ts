import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import sharp, { type SharpOptions } from "sharp";

/**
 * A connector's icon, read once when it is added or refreshed and kept on its row as a
 * data URL, so the page never loads anything from the server's host. The addresses are
 * the ones the server lists (serverInfo.icons, MCP 2025-11-25), then its host's
 * /favicon.ico, then <link rel="icon"> / apple-touch-icon discovered from the host's
 * root HTML <head>. Each goes through NetGuard.fetch, which the caller passes: public
 * addresses only, every redirect checked.
 *
 * A PNG, JPEG, GIF, WebP or ICO is decoded and drawn again as a small PNG. An SVG is kept
 * as it came, small ones only: the page shows it in an <img>, where it cannot run scripts
 * or load anything. SVG never reaches sharp, so librsvg never reads a server's file.
 */
const SIDE = 80;
const MAX_BYTES = 1_000_000;
const MAX_SVG_BYTES = 32_000;
const MAX_HTML_BYTES = 128_000;
const MAX_LISTED = 3;
const MAX_PIXELS = 4096 * 4096;
const SOURCE_TIMEOUT = "4 seconds";
const TIMEOUT = "8 seconds";
const USER_AGENT = "PonderChat/1.0 (+https://chat.bwh.tech)";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const SVG = /^image\/svg\+xml/i;
const HTML = /^(text\/html|application\/xhtml\+xml)\b/i;
const DARK_MEDIA = /prefers-color-scheme\s*:\s*dark/i;
const ICON_REL = new Set(["icon", "apple-touch-icon", "apple-touch-icon-precomposed"]);
const LINK_TAG = /<link\b[^>]*>/gi;
const LINK_ATTR = /([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The icon addresses a server lists, rasters first: https and data: only. */
export function listedIcons(icons: unknown): string[] {
	if (!Array.isArray(icons)) return [];
	const sources = (icons as { src?: unknown; mimeType?: unknown }[]).flatMap((icon) => {
		const src = typeof icon?.src === "string" ? icon.src : "";
		if (!/^(https:|data:image\/)/i.test(src) || src.length > 100_000) return [];
		return [{ src, svg: (typeof icon.mimeType === "string" && SVG.test(icon.mimeType)) || /\.svg$|^data:image\/svg/i.test(src) }];
	});
	return [...sources.filter((icon) => !icon.svg), ...sources.filter((icon) => icon.svg)].slice(0, MAX_LISTED).map((icon) => icon.src);
}

/**
 * Icon addresses declared in an HTML document's <head> (<link rel="icon">, shortcut icon,
 * apple-touch-icon), rasters first and largest first. Dark-only icons are skipped because
 * ConnectorAvatar renders icons on a white tile.
 */
export function htmlIcons(html: string, baseUrl: string): string[] {
	const baseProtocol = safeProtocol(baseUrl);
	if (baseProtocol !== "https:" && baseProtocol !== "http:") return [];
	const headEnd = html.search(/<\/head\b/i);
	const head = (headEnd >= 0 ? html.slice(0, headEnd) : html).replace(/<!--[\s\S]*?-->/g, "");

	const best = new Map<string, { src: string; svg: boolean; size: number }>();
	for (const match of head.matchAll(LINK_TAG)) {
		const attrs = parseAttrs(match[0]);
		const rels = new Set((attrs.rel ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean));
		if (![...rels].some((token) => ICON_REL.has(token))) continue;
		if (attrs.media && DARK_MEDIA.test(attrs.media)) continue;
		const src = resolveIconHref(attrs.href ?? "", baseUrl, baseProtocol);
		if (!src) continue;
		const svg = (Boolean(attrs.type) && SVG.test(attrs.type!)) || /\.svg(?:[?#]|$)|^data:image\/svg/i.test(src);
		const touch = rels.has("apple-touch-icon") || rels.has("apple-touch-icon-precomposed");
		const size = parsedSize(attrs.sizes, touch ? 180 : 48);
		const prev = best.get(src);
		if (!prev || (!svg && prev.svg) || (svg === prev.svg && size > prev.size)) best.set(src, { src, svg, size });
	}
	return [...best.values()]
		.sort((a, b) => Number(a.svg) - Number(b.svg) || b.size - a.size)
		.slice(0, MAX_LISTED)
		.map((item) => item.src);
}

/** The icon as a data URL, or null when none of the addresses gives an image. */
export const fetchIcon = Effect.fn("Connectors.fetchIcon")(function* (guardedFetch: typeof fetch, serverUrl: string, listed: readonly string[]) {
	const found = yield* Effect.gen(function* () {
		const tried = new Set<string>();
		const direct = yield* trySources(guardedFetch, [...listed, new URL("/favicon.ico", serverUrl).href], tried);
		if (direct) return direct;

		const pageUrl = new URL("/", serverUrl).href;
		const discovered = yield* Effect.tryPromise((signal) => pageIcons(guardedFetch, pageUrl, signal)).pipe(Effect.timeout(SOURCE_TIMEOUT), Effect.option);
		if (Option.isNone(discovered) || !discovered.value.length) return null;
		return yield* trySources(guardedFetch, discovered.value, tried);
	}).pipe(Effect.timeout(TIMEOUT), Effect.option);
	return Option.getOrNull(found);
});

const trySources = Effect.fn("Connectors.tryIconSources")(function* (guardedFetch: typeof fetch, sources: readonly string[], tried: Set<string>) {
	for (const source of sources) {
		if (tried.has(source)) continue;
		tried.add(source);
		const icon = yield* Effect.tryPromise((signal) => load(guardedFetch, source, signal)).pipe(Effect.timeout(SOURCE_TIMEOUT), Effect.option);
		if (Option.isSome(icon) && icon.value) return icon.value;
	}
	return null;
});

async function pageIcons(guardedFetch: typeof fetch, pageUrl: string, signal: AbortSignal) {
	const response = await guardedFetch(pageUrl, {
		signal,
		headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "user-agent": USER_AGENT },
	});
	if (!response.ok || !HTML.test(response.headers.get("content-type") ?? "")) {
		await response.body?.cancel();
		return [];
	}
	const html = await readHtmlHead(response);
	return htmlIcons(html, response.url || pageUrl);
}

/** Read the start of an HTML response until </head> or MAX_HTML_BYTES, then cancel the rest. */
async function readHtmlHead(response: Response) {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let html = "";
	let size = 0;
	try {
		for (let read = await reader.read(); !read.done; read = await reader.read()) {
			const remaining = MAX_HTML_BYTES - size;
			const chunk = read.value.byteLength > remaining ? read.value.subarray(0, remaining) : read.value;
			size += chunk.byteLength;
			html += decoder.decode(chunk, { stream: true });
			if (/<\/head\b/i.test(html) || size >= MAX_HTML_BYTES) {
				await reader.cancel();
				break;
			}
		}
	} catch {
		await reader.cancel().catch(() => undefined);
	}
	return html + decoder.decode();
}

function parseAttrs(tag: string) {
	const attrs: Record<string, string> = {};
	const body = tag.slice(5, tag.endsWith("/>") ? -2 : -1);
	for (const match of body.matchAll(LINK_ATTR)) {
		const name = match[1]?.toLowerCase();
		if (!name) continue;
		attrs[name] = (match[2] ?? match[3] ?? match[4] ?? "").replace(/&amp;/gi, "&");
	}
	return attrs;
}

function resolveIconHref(href: string, baseUrl: string, baseProtocol: string) {
	const trimmed = href.trim();
	if (!trimmed) return undefined;
	if (/^data:/i.test(trimmed)) return /^data:image\//i.test(trimmed) && trimmed.length <= 100_000 ? trimmed : undefined;
	try {
		const resolved = new URL(trimmed, baseUrl);
		if (resolved.protocol === "https:") return resolved.href;
		if (resolved.protocol === "http:" && baseProtocol === "http:") return resolved.href;
		return undefined;
	} catch {
		return undefined;
	}
}

function safeProtocol(url: string) {
	try {
		return new URL(url).protocol;
	} catch {
		return "";
	}
}

function parsedSize(sizes: string | undefined, fallback: number) {
	if (!sizes) return fallback;
	let largest = 0;
	for (const match of sizes.matchAll(/(\d+)\s*x\s*(\d+)/gi)) {
		largest = Math.max(largest, Number(match[1]), Number(match[2]));
	}
	return largest || fallback;
}

async function load(guardedFetch: typeof fetch, source: string, signal: AbortSignal) {
	// A data: URL is read in place; only https goes through the guard.
	const response = source.startsWith("data:")
		? await fetch(source, { signal })
		: await guardedFetch(source, { signal, headers: { accept: "image/*", "user-agent": USER_AGENT } });
	if (!response.ok || Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
		await response.body?.cancel();
		return undefined;
	}
	const bytes = await readCapped(response);
	return bytes && iconFrom(bytes, response.headers.get("content-type") ?? "");
}

async function readCapped(response: Response) {
	const reader = response.body?.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (let read = await reader?.read(); read && !read.done; read = await reader!.read()) {
		size += read.value.byteLength;
		if (size > MAX_BYTES) {
			await reader!.cancel();
			return undefined;
		}
		chunks.push(read.value);
	}
	return Buffer.concat(chunks);
}

/** The bytes as an icon's data URL, or undefined when they are not an image Ponder takes. */
export async function iconFrom(bytes: Buffer, type: string) {
	if (SVG.test(type)) return bytes.length <= MAX_SVG_BYTES && bytes.includes("<svg") ? `data:image/svg+xml;base64,${bytes.toString("base64")}` : undefined;
	const image = rasterOf(bytes);
	const png = await image
		?.resize(SIDE, SIDE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.png()
		.toBuffer()
		.catch(() => undefined);
	return png && `data:image/png;base64,${png.toString("base64")}`;
}

/** sharp on the bytes, only when they start as a raster format does: never an SVG. */
function rasterOf(bytes: Buffer) {
	if (bytes.length < 12) return undefined;
	const options = { failOn: "error", limitInputPixels: MAX_PIXELS } as const;
	const head = bytes.subarray(0, 4);
	const webp = head.toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
	if (head.equals(PNG) || head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || head.toString("latin1") === "GIF8" || webp) return sharp(bytes, options);
	if (head.equals(Buffer.from([0, 0, 1, 0]))) return icoImage(bytes, options);
	return undefined;
}

/** The largest PNG or 32-bit bitmap in an ICO file. */
function icoImage(bytes: Buffer, options: SharpOptions) {
	const entries: { side: number; data: Buffer }[] = [];
	for (let at = 6; entries.length < bytes.readUInt16LE(4) && at + 16 <= bytes.length; at += 16) {
		const size = bytes.readUInt32LE(at + 8);
		const offset = bytes.readUInt32LE(at + 12);
		entries.push({ side: bytes[at] || 256, data: offset + size <= bytes.length ? bytes.subarray(offset, offset + size) : Buffer.alloc(0) });
	}
	for (const { data } of entries.sort((a, b) => b.side - a.side)) {
		if (data.length > 4 && data.subarray(0, 4).equals(PNG)) return sharp(data, options);
		const bitmap = bitmapOf(data);
		if (bitmap) return bitmap;
	}
	return undefined;
}

/** An ICO's 32-bit bitmap: rows bottom up, in BGRA, with the height counted twice. */
function bitmapOf(dib: Buffer) {
	if (dib.length < 40) return undefined;
	const header = dib.readUInt32LE(0);
	const width = dib.readInt32LE(4);
	const height = dib.readInt32LE(8) / 2;
	if (dib.readUInt16LE(14) !== 32 || !Number.isInteger(height) || width < 1 || width > 256 || height < 1 || height > 256 || header + width * height * 4 > dib.length) return undefined;
	const rgba = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const from = header + ((height - 1 - y) * width + x) * 4;
			const to = (y * width + x) * 4;
			rgba[to] = dib[from + 2]!;
			rgba[to + 1] = dib[from + 1]!;
			rgba[to + 2] = dib[from]!;
			rgba[to + 3] = dib[from + 3]!;
		}
	// An old 32-bit icon leaves alpha at 0 and keeps its transparency in the AND mask; read it as opaque.
	if (!rgba.some((value, index) => index % 4 === 3 && value > 0)) for (let index = 3; index < rgba.length; index += 4) rgba[index] = 255;
	return sharp(rgba, { raw: { width, height, channels: 4 } });
}
