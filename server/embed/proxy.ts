import { DASHBOARD_AUTH_REQUIRED_MESSAGE, DASHBOARD_ROUTE_MESSAGE, type DashboardLaunchBlockReason } from "../../shared/dashboards.ts";

/**
 * What the embed host (app.ts) changes on the way to the Frappe site and back. Pure, so
 * each rule can be tested without a server. docs/adr/0002 says why each one is there.
 */

/**
 * Headers that never go to the Frappe site. The browser's cookies are the embed host's
 * own; Origin, Referer and Sec-Fetch-* name the embed host, which Frappe does not know.
 * frappe-ui sends X-Frappe-Site-Name with the page's host name (`embed.localhost`), and a
 * multi-tenant Frappe answers 404 to it. Ponder sets Host and Authorization itself. The
 * hop-by-hop headers (Upgrade, TE, Trailer) and Cloudflare's own name the connection to the
 * embed host, not one to the Frappe site. Service-Worker never gets this far (app.ts).
 */
const REQUEST_DROPPED = new Set([
	"cookie",
	"authorization",
	"origin",
	"referer",
	"sec-fetch-site",
	"sec-fetch-mode",
	"sec-fetch-dest",
	"sec-fetch-user",
	"host",
	"connection",
	"keep-alive",
	"content-length",
	"accept-encoding",
	"transfer-encoding",
	"x-frappe-site-name",
	"upgrade",
	"te",
	"trailer",
	"x-forwarded-for",
	"x-forwarded-host",
	"x-forwarded-proto",
	"forwarded",
	"cf-connecting-ip",
	"cf-ipcountry",
	"cf-ray",
	"cdn-loop",
	"x-real-ip",
	"service-worker",
]);

/**
 * Headers that never come back from the Frappe site. Its cookies (`sid` above all) and its
 * frame rules: the embed host sets its own. Service-Worker-Allowed would let a script
 * of one site claim more of the embed origin, which all sites share (docs/adr/0002).
 */
const RESPONSE_DROPPED = new Set([
	"x-frame-options",
	"set-cookie",
	"content-security-policy",
	"content-security-policy-report-only",
	"transfer-encoding",
	"connection",
	"keep-alive",
	"www-authenticate",
	"strict-transport-security",
	"service-worker-allowed",
	"cdn-cache-control",
	"cloudflare-cdn-cache-control",
	"surrogate-control",
]);

/** Dropped only when the proxy decodes or rewrites the body (e.g. HTML route-script injection). */
const REWRITTEN_BODY_DROPPED = new Set(["content-encoding", "content-length"]);

const ALLOWED_ENCODINGS = new Set(["br", "gzip", "deflate"]);

/** Filters an incoming Accept-Encoding header to the supported passthrough subset (`br, gzip, deflate`). */
export function sanitizeAcceptEncoding(header: string | null): string | null {
	if (!header) return null;
	const kept: string[] = [];
	const seen = new Set<string>();
	for (const part of header.split(",")) {
		const [rawName, ...params] = part.split(";");
		const name = rawName?.trim().toLowerCase() ?? "";
		if (!ALLOWED_ENCODINGS.has(name) || seen.has(name)) continue;
		const rejected = params.some((param) => {
			const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
			return match !== null && Number(match[1]) === 0;
		});
		if (rejected) continue;
		seen.add(name);
		kept.push(name);
	}
	return kept.length ? kept.join(", ") : null;
}

/**
 * Whether a response is a cacheable static asset on the Frappe site: under `/assets/`, not
 * HTML, and not a download attachment. Static assets use `private, no-cache` so reloads
 * revalidate via ETag/Last-Modified (304) while site switches clear them via Clear-Site-Data.
 */
export function isStaticAsset(path: string, contentType: string | null, contentDisposition: string | null = null): boolean {
	if (!path.startsWith("/assets/")) return false;
	if (/^\s*attachment/i.test(contentDisposition ?? "")) return false;
	return !(contentType ?? "").toLowerCase().startsWith("text/html");
}

/**
 * The address on the Frappe site for a request to the embed host: the same path and query,
 * on the site's origin only. Built as text and parsed once, so "//evil.example/x" stays a
 * path on the site. Null when it would leave the site.
 */
export function upstreamUrl(frappeOrigin: string, pathAndQuery: string): URL | null {
	if (!pathAndQuery.startsWith("/")) return null;
	let url: URL;
	try {
		url = new URL(`${frappeOrigin}${pathAndQuery}`);
	} catch {
		return null;
	}
	return url.origin === frappeOrigin ? url : null;
}

/** The request's headers for the Frappe site: the person's token, the site's host, and nothing that names the embed host. */
export function upstreamHeaders(incoming: Headers, accessToken: string, frappeHost: string): Headers {
	const headers = new Headers();
	incoming.forEach((value, name) => {
		if (!REQUEST_DROPPED.has(name.toLowerCase())) headers.append(name, value);
	});
	const encoding = sanitizeAcceptEncoding(incoming.get("accept-encoding"));
	if (encoding) headers.set("accept-encoding", encoding);
	headers.set("authorization", `Bearer ${accessToken}`);
	headers.set("host", frappeHost);
	return headers;
}

export type DownstreamHeaderOptions = {
	/** Keep content-encoding and content-length when streaming an unmodified upstream body. */
	readonly passthrough?: boolean;
	/** Allow conditional browser caching (`private, no-cache`) for static `/assets/` responses. */
	readonly staticAsset?: boolean;
};

/** The Frappe site's response headers, without its cookies, frame rules, or CDN cache overrides. */
export function downstreamHeaders(upstream: Headers, options: DownstreamHeaderOptions = {}): Headers {
	const headers = new Headers();
	upstream.forEach((value, name) => {
		const lower = name.toLowerCase();
		if (RESPONSE_DROPPED.has(lower)) return;
		if (!options.passthrough && REWRITTEN_BODY_DROPPED.has(lower)) return;
		headers.append(name, value);
	});
	// Static assets revalidate with ETag/Last-Modified and are cleared on site switch via Clear-Site-Data.
	// HTML pages, API answers, redirects, and errors always use no-store.
	headers.set("cache-control", options.staticAsset ? "private, no-cache" : "no-store");
	return headers;
}

/**
 * A redirect's Location, on the embed host: a relative one, or one on the Frappe site,
 * keeps its path, query and hash. Null for any other site: the frame never follows the
 * Frappe site off itself through the proxy.
 */
export function embedLocation(location: string, upstream: URL, embedOrigin: string): string | null {
	let target: URL;
	try {
		target = new URL(location, upstream);
	} catch {
		return null;
	}
	if (target.origin !== upstream.origin) return null;
	return `${embedOrigin}${target.pathname}${target.search}${target.hash}`;
}

/** The frame-ancestors rule: only the Ponder page that launched the Dashboard may hold it. */
export function frameAncestors(parentOrigins: ReadonlyArray<string>) {
	return `frame-ancestors ${parentOrigins.length ? parentOrigins.join(" ") : "'none'"}`;
}

/** A string as a JavaScript literal inside a <script>: "<" escaped, so it can't close the tag. */
const scriptLiteral = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * The script added to the Frappe site's pages. It tells the Ponder page where the frame is,
 * once per change (pushState, replaceState, popstate, hashchange, load), only to that page's
 * origin. A link to another site opens in a new tab, never inside the frame.
 */
export function routeScript(parentOrigin: string) {
	return `<script data-ponder-embed="1">(function(){var P=${scriptLiteral(parentOrigin)},T=${scriptLiteral(DASHBOARD_ROUTE_MESSAGE)},last=null;function send(){var p=location.pathname+location.search+location.hash;if(p===last)return;last=p;try{window.parent.postMessage({type:T,path:p},P)}catch(e){}}["pushState","replaceState"].forEach(function(k){var o=history[k];history[k]=function(){var r=o.apply(this,arguments);send();return r}});addEventListener("popstate",send);addEventListener("hashchange",send);addEventListener("load",send);send();document.addEventListener("click",function(e){var t=e.target,a=t&&t.closest?t.closest("a[href]"):null;if(!a)return;var u;try{u=new URL(a.getAttribute("href"),location.href)}catch(x){return}if((u.protocol==="http:"||u.protocol==="https:")&&u.origin!==location.origin){e.preventDefault();e.stopPropagation();window.open(u.href,"_blank","noopener,noreferrer")}},true)})();</script>`;
}

/**
 * Whether a response gets the route script: a page, never an /api/ answer (Frappe's HTML
 * error bodies stay as they are), and never a download (Content-Disposition: attachment).
 */
export function takesRouteScript(path: string, contentType: string | null, contentDisposition: string | null = null) {
	if (/^\s*attachment/i.test(contentDisposition ?? "")) return false;
	return !path.startsWith("/api/") && (contentType ?? "").toLowerCase().startsWith("text/html");
}

/** The most of a page that the proxy holds to add the route script. A bigger page goes through as it came. */
export const MAX_ROUTE_SCRIPT_BYTES = 5 * 1024 * 1024;
/** The most of a request body that the proxy holds so it can send Content-Length. WSGI/Frappe drops chunked form POST bodies. */
export const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;

/** A stream read up to a byte limit: all of it, or, past the limit, a stream of all of it as it came. */
export type ReadBytes = { kind: "whole"; bytes: Uint8Array<ArrayBuffer> } | { kind: "too_big"; body: ReadableStream<Uint8Array> };
/** A page as readPage found it: all of it, or, past the limit, a stream of all of it as it came. */
export type ReadPage = { kind: "whole"; html: string } | { kind: "too_big"; body: ReadableStream<Uint8Array> };

/**
 * Reads a body up to `max` bytes. Past that, it goes on as it came: a stream of the chunks
 * read so far, then the rest of the body, never held. When `signal` aborts (the read took
 * too long, or the request went away), the body is cancelled and the promise rejects.
 */
export async function readBounded(body: ReadableStream<Uint8Array>, max: number, signal: AbortSignal): Promise<ReadBytes> {
	const reader = body.getReader();
	const stop = () => void reader.cancel(signal.reason).catch(() => undefined);
	if (signal.aborted) stop();
	else signal.addEventListener("abort", stop, { once: true });
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (signal.aborted) throw signal.reason;
			if (done) return { kind: "whole", bytes: concat(chunks, size) };
			chunks.push(value);
			size += value.byteLength;
			if (size > max) return { kind: "too_big", body: resumed(chunks, reader) };
		}
	} catch (error) {
		stop();
		throw error;
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

/**
 * Reads a page to add the route script to, up to `max` bytes. Past that, the page goes on as
 * it came: a stream of the chunks read so far, then the rest of the site's body, never held.
 * When `signal` aborts (the read took too long, or the request went away), the site's body
 * is cancelled and the promise rejects.
 */
export async function readPage(body: ReadableStream<Uint8Array>, max: number, signal: AbortSignal): Promise<ReadPage> {
	const read = await readBounded(body, max, signal);
	return read.kind === "whole" ? { kind: "whole", html: new TextDecoder().decode(read.bytes) } : read;
}

function concat(chunks: ReadonlyArray<Uint8Array>, size: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(new ArrayBuffer(size));
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/** The chunks already read, then the rest of the reader's stream. Cancelling it cancels the site's body. */
function resumed(chunks: Uint8Array[], reader: ReadableStreamDefaultReader<Uint8Array>) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks.splice(0)) controller.enqueue(chunk);
		},
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}

/** The page with the route script before </head>, else before </body>, else at its start. */
export function withRouteScript(html: string, parentOrigin: string) {
	const script = routeScript(parentOrigin);
	for (const tag of [/<\/head>/i, /<\/body>/i]) {
		const match = tag.exec(html);
		if (match) return `${html.slice(0, match.index)}${script}${html.slice(match.index)}`;
	}
	return `${script}${html}`;
}

/** The origin of a URL header (Origin, Referer), or null when it is not a URL. */
function originOf(value: string) {
	try {
		return new URL(value).origin;
	} catch {
		return null;
	}
}

/**
 * Whether the request comes from the embed host's own pages, or from the person themselves.
 * The session cookie can be SameSite=None, so a browser sends it with a request that any other
 * site starts too, such as a form that posts to the embed host. The proxy signs each request
 * with the person's token, so such a request would act on the Frappe site as them.
 *
 * - With Sec-Fetch-Site: only "same-origin" (the frame's own pages) and "none" (the address
 *   bar, a bookmark).
 * - Without it (a client that is no browser, or a browser too old to send it): an Origin, if
 *   there is one, must be the embed host's. A request that may change something (any method
 *   but GET and HEAD) must also show that it is the embed host's own, by its Origin or else
 *   by its Referer.
 */
export function fromEmbedHost(headers: Headers, method: string, embedOrigin: string) {
	const site = headers.get("sec-fetch-site");
	if (site !== null) return ["same-origin", "none"].includes(site.trim().toLowerCase());
	const origin = headers.get("origin");
	if (origin !== null && originOf(origin) !== embedOrigin) return false;
	if (["GET", "HEAD"].includes(method.toUpperCase())) return true;
	if (origin !== null) return true;
	const referer = headers.get("referer");
	return referer !== null && originOf(referer) === embedOrigin;
}

/**
 * A request to install a Service Worker on the embed origin. Every Frappe site shares that
 * origin, so one site's worker would see the requests of every other site's Dashboard
 * (docs/adr/0002). Refused always: Desk and Frappe's pages work without one.
 */
export function isServiceWorkerRequest(headers: Headers) {
	return (headers.get("service-worker") ?? "").trim().toLowerCase() === "script" || (headers.get("sec-fetch-dest") ?? "").trim().toLowerCase() === "serviceworker";
}

/**
 * The launch's answer: a page that sends the frame on to the Dashboard's path. A redirect
 * would keep the Ponder page as the request's initiator, so the browser would call the first
 * page cross-site, and fromEmbedHost would refuse it. location.replace keeps the launch
 * address, with its token, out of the frame's history.
 */
export function launchPage(path: string) {
	const attribute = path.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
	return `<!doctype html><html><head><meta charset="utf-8"><title>Dashboard</title><noscript><meta http-equiv="refresh" content="0;url=${attribute}"></noscript></head><body><script>location.replace(${scriptLiteral(path)})</script></body></html>`;
}

/** A request for a page that the frame navigates to, not for a script, a style or an API answer. */
export function isDocumentRequest(headers: Headers, path: string) {
	const destination = headers.get("sec-fetch-dest");
	if (destination) return destination === "document" || destination === "iframe";
	return !path.startsWith("/api/") && (headers.get("accept") ?? "").includes("text/html");
}

function escapeHtml(value: string) {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * A small page for the frame when the person must act in Ponder first: it tells the Ponder
 * page why, only to the given origins, and says it in words for a frame opened by itself.
 */
export function authRequiredPage(reason: DashboardLaunchBlockReason, parentOrigins: ReadonlyArray<string>, brandName = "Ponder") {
	const message = scriptLiteral(DASHBOARD_AUTH_REQUIRED_MESSAGE);
	const posts = parentOrigins.map((origin) => `try{window.parent.postMessage({type:${message},reason:${scriptLiteral(reason)}},${scriptLiteral(origin)})}catch(e){}`).join("");
	return `<!doctype html><html><head><meta charset="utf-8"><title>Dashboard</title></head><body><p>Open this Dashboard again from ${escapeHtml(brandName)}.</p><script>${posts}</script></body></html>`;
}
