import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { type Context, Hono } from "hono";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { DashboardLaunchBlockReason } from "../../shared/dashboards.ts";
import * as Auth from "../auth/Auth.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import { embedOriginOf, embedSameSite } from "../config.ts";
import { describeError } from "../mcp/errors.ts";
import * as NetGuard from "../net/NetGuard.ts";
import { guardedRequest } from "../net/NetGuard.ts";
import { route } from "../runtime/route.ts";
import { withPeer } from "../tracing/http.ts";
import * as Dashboards from "../workspaces/dashboards/Dashboards.ts";
import {
	authRequiredPage,
	downstreamHeaders,
	embedLocation,
	frameAncestors,
	fromEmbedHost,
	isDocumentRequest,
	isServiceWorkerRequest,
	isStaticAsset,
	launchPage,
	MAX_REQUEST_BODY_BYTES,
	MAX_ROUTE_SCRIPT_BYTES,
	readBounded,
	readPage,
	takesRouteScript,
	upstreamHeaders,
	upstreamUrl,
	withRouteScript,
} from "./proxy.ts";
import { cookieValue, launchCookies, openSession, SESSION_COOKIE, sealSession } from "./session.ts";

/**
 * The embed host (PONDER_EMBED_HOST, docs/adr/0002): Dashboards' frames, and nothing else.
 * app.ts sends every request for that host here, before any of Ponder's own routes, so
 * none of them (/api, /admin, /_internal, the pages) answers on it.
 *
 * - GET /_ponder/launch?token=…: takes a launch token once (Dashboards.openLaunch), sets
 *   the session cookie and the two cookies Frappe's pages read (session.ts), and sends the
 *   frame on to the Dashboard's path from a page of its own (proxy.ts launchPage).
 * - Every other address: the Frappe site's, through the net guard, with the person's own
 *   token, checked again on each request (Dashboards.authorizeSession). proxy.ts says what
 *   changes on the way. A request that another site started is refused (fromEmbedHost):
 *   the session cookie goes with it too, and the proxy would sign it as the person.
 *
 * Only the Ponder page that launched the Dashboard may frame it (frame-ancestors), and the
 * frame's messages go only to it. Nothing here logs a path, a title, a token or what the
 * site said.
 *
 * Every Frappe site shares the embed origin, so nothing one site's pages leave there may
 * reach another's: a Service Worker is refused on every address, and a launch for another
 * site than the last one clears the origin's storage (Clear-Site-Data, docs/adr/0002).
 */
const UPSTREAM_TIMEOUT = "3 minutes";
/** How long the proxy waits for an incoming request body to buffer. */
const REQUEST_BODY_TIMEOUT = "30 seconds";
/** How long the proxy waits for a whole HTML page to add the route script to. */
const PAGE_READ_TIMEOUT = "2 minutes";
const NO_BODY = new Set([101, 204, 205, 304]);

const policy = (origins: ReadonlyArray<string>) => ({ "Content-Security-Policy": frameAncestors(origins), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });

/** The frame must go back to Ponder: a page that says why to the Ponder page, or a plain 401 for a script or an API call. */
function needsPonder(c: Context, reason: DashboardLaunchBlockReason, origins: ReadonlyArray<string>, brandName: string, status: 401 | 404 = 401) {
	const url = new URL(c.req.url);
	if (isDocumentRequest(c.req.raw.headers, url.pathname)) return c.html(authRequiredPage(reason, origins, brandName), status, policy(origins));
	return c.text(status === 401 ? `Open this Dashboard again from ${brandName}.` : "Not found", status, policy(origins));
}

export const embedApp = new Hono()
	// Before anything else, on every address: a worker of one site would see every other site's Dashboards.
	.use("*", async (c, next) => {
		if (isServiceWorkerRequest(c.req.raw.headers)) return c.text("A Dashboard can't install a service worker.", 403, { "Cache-Control": "no-store" });
		await next();
	})

	.get("/_ponder/launch", (c) =>
		route(
			c,
			Effect.gen(function* () {
				const config = yield* PonderConfig.PonderConfig;
				const brand = Branding.shortAppName(yield* Branding.currentAppName);
				const trusted = Auth.trustedOrigins(config.hosts);
				const opened = yield* Dashboards.Dashboards.use((dashboards) => dashboards.openLaunch(c.req.query("token") ?? ""));
				if (opened.kind === "invalid") return c.text(`This link expired or was used already. Open the Dashboard again from ${brand}.`, 401, policy(trusted));
				if (opened.kind === "blocked") return c.html(authRequiredPage(opened.reason, [opened.parentOrigin], brand), 401, policy([opened.parentOrigin]));
				const embedHost = Option.getOrElse(config.embedHost, () => new URL(c.req.url).host);
				const sameSite = embedSameSite(embedHost, opened.session.parentOrigin);
				// A new session, another person or Ponder session, or another site: what the last page kept on the shared origin goes.
				// "cache", "storage" clears cached static assets and storage while leaving the launch cookies intact.
				const prior = yield* openSession(cookieValue(c.req.header("cookie"), SESSION_COOKIE));
				if (
					Option.isNone(prior) ||
					prior.value.frappeOrigin !== opened.session.frappeOrigin ||
					prior.value.userId !== opened.session.userId ||
					prior.value.sessionId !== opened.session.sessionId
				)
					c.header("Clear-Site-Data", '"cache", "storage"');
				for (const cookie of launchCookies(yield* sealSession(opened.session), opened.user, opened.systemUser, sameSite)) c.header("Set-Cookie", cookie, { append: true });
				// A path of the site only: the Dashboard's path is checked when it is saved (dashboards/paths.ts).
				const path = opened.path.startsWith("/") && !/^\/[/\\]/.test(opened.path) ? opened.path : "/";
				return c.html(launchPage(path), 200, policy([opened.session.parentOrigin]));
			}).pipe(Effect.withSpan("embed.launch")),
		),
	)

	.all("/_ponder/*", (c) => c.text("Not found", 404))

	.all("*", (c) => {
		const sealed = cookieValue(c.req.header("cookie"), SESSION_COOKIE);
		return route(
			c,
			Effect.gen(function* () {
				const config = yield* PonderConfig.PonderConfig;
				const guard = yield* NetGuard.NetGuard;
				const brand = Branding.shortAppName(yield* Branding.currentAppName);
				const trusted = Auth.trustedOrigins(config.hosts);
				const embedOrigin = embedOriginOf(Option.getOrElse(config.embedHost, () => new URL(c.req.url).host));
				if (!fromEmbedHost(c.req.raw.headers, c.req.method, embedOrigin))
					return c.text(`This request came from another site. Open the Dashboard from ${brand}.`, 403, policy(trusted));
				const found = yield* openSession(sealed);
				if (Option.isNone(found)) return needsPonder(c, "needs_sign_in", trusted, brand);
				const session = found.value;
				const parent = [session.parentOrigin];
				const access = yield* Dashboards.Dashboards.use((dashboards) => dashboards.authorizeSession(session));
				if (access.kind === "signed_out") return needsPonder(c, "needs_sign_in", parent, brand);
				if (access.kind === "gone") return needsPonder(c, "error", parent, brand, 404);
				if (access.kind === "blocked") return needsPonder(c, access.reason, parent, brand);

				const requested = new URL(c.req.url);
				const target = upstreamUrl(session.frappeOrigin, `${requested.pathname}${requested.search}`);
				if (!target) return c.text("Bad request", 400, policy(parent));
				const method = c.req.method.toUpperCase();
				const requestHeaders = upstreamHeaders(c.req.raw.headers, access.accessToken, target.host);
				let requestBody: Uint8Array | ReadableStream<Uint8Array> | null = null;
				if (method !== "GET" && method !== "HEAD" && c.req.raw.body) {
					const incoming = c.req.raw.body;
					const buffered = yield* Effect.tryPromise({ try: (signal) => readBounded(incoming, MAX_REQUEST_BODY_BYTES, signal), catch: (error) => error }).pipe(
						Effect.timeout(REQUEST_BODY_TIMEOUT),
						Effect.result,
					);
					if (Result.isFailure(buffered)) {
						const timedOut = Cause.isTimeoutError(buffered.failure);
						return c.text(timedOut ? "The request took too long." : "The request body could not be read.", timedOut ? 408 : 400, policy(parent));
					}
					if (buffered.success.kind === "whole") {
						requestBody = buffered.success.bytes;
						requestHeaders.set("content-length", String(buffered.success.bytes.byteLength));
					} else {
						requestBody = buffered.success.body;
					}
				}
				const fetched = yield* Effect.tryPromise({
					try: (signal) => withPeer("mcp", () => guardedRequest(guard, target, { method, headers: requestHeaders, body: requestBody, signal })),
					catch: (error) => error,
				}).pipe(Effect.timeout(UPSTREAM_TIMEOUT), Effect.result);
				if (Result.isFailure(fetched)) {
					yield* Effect.logWarning("embed: the Frappe site did not answer:", describeError(fetched.failure));
					return c.text("The site could not be reached. Try again.", 502, policy(parent));
				}
				const upstream = fetched.success;
				const drain = () => Effect.promise(() => upstream.body.dump({ limit: 16_384 }).catch(() => undefined));

				// Revoked, or not allowed for pages (scope "mcp"): evict cache immediately so the person acts in Ponder first.
				if (upstream.status === 401) {
					yield* Dashboards.Dashboards.use((dashboards) => dashboards.invalidateAuthz({ userId: session.userId, sharedConnectorId: session.sharedConnectorId }));
					yield* drain();
					if (isDocumentRequest(c.req.raw.headers, requested.pathname)) return c.html(authRequiredPage("needs_sign_in", parent, brand), 401, policy(parent));
					const headers = downstreamHeaders(upstream.headers);
					headers.set("Content-Security-Policy", frameAncestors(parent));
					return new Response(null, { status: 401, headers });
				}

				const contentType = upstream.headers.get("content-type");
				const contentDisposition = upstream.headers.get("content-disposition");
				const rewriteHtml = takesRouteScript(requested.pathname, contentType, contentDisposition);
				const staticAsset =
					!rewriteHtml &&
					(method === "GET" || method === "HEAD") &&
					(upstream.status === 200 || upstream.status === 304) &&
					isStaticAsset(requested.pathname, contentType, contentDisposition);
				const location = upstream.headers.get("location");
				if (upstream.status >= 300 && upstream.status < 400 && location) {
					const rewritten = embedLocation(location, target, embedOrigin);
					if (!rewritten) {
						yield* drain();
						return c.text("This page sends you to another site, which a Dashboard can't open.", 403, policy(parent));
					}
					const headers = downstreamHeaders(upstream.headers, { passthrough: !rewriteHtml });
					headers.set("Content-Security-Policy", frameAncestors(parent));
					headers.set("location", rewritten);
					if (NO_BODY.has(upstream.status) || method === "HEAD") {
						yield* drain();
						return new Response(null, { status: upstream.status, headers });
					}
					return new Response(nodeToWebStream(upstream.body), { status: upstream.status, headers });
				}
				if (NO_BODY.has(upstream.status) || method === "HEAD") {
					yield* drain();
					const headers = downstreamHeaders(upstream.headers, { passthrough: !rewriteHtml, staticAsset });
					headers.set("Content-Security-Policy", frameAncestors(parent));
					return new Response(null, { status: upstream.status, headers });
				}
				if (rewriteHtml) {
					const decoded = decodeHtmlStream(upstream.body, upstream.headers.get("content-encoding"));
					if (decoded) {
						const headers = downstreamHeaders(upstream.headers, { passthrough: false, staticAsset: false });
						headers.set("Content-Security-Policy", frameAncestors(parent));
						const page = yield* Effect.tryPromise({
							try: (signal) => readPage(nodeToWebStream(decoded), MAX_ROUTE_SCRIPT_BYTES, signal),
							catch: (error) => error,
						}).pipe(Effect.timeout(PAGE_READ_TIMEOUT), Effect.result);
						if (Result.isFailure(page)) {
							yield* Effect.logWarning("embed: the Frappe site's page did not arrive:", describeError(page.failure));
							if (Cause.isTimeoutError(page.failure)) return c.text("The site took too long to answer. Try again.", 504, policy(parent));
							return c.text("The site could not be reached. Try again.", 502, policy(parent));
						}
						// Past the limit the page goes on as it came, without the route script: the Ponder page shows the Dashboard's own path.
						if (page.success.kind === "too_big") return new Response(page.success.body, { status: upstream.status, headers });
						return new Response(withRouteScript(page.success.html, session.parentOrigin), { status: upstream.status, headers });
					}
				}
				const headers = downstreamHeaders(upstream.headers, { passthrough: true, staticAsset });
				headers.set("Content-Security-Policy", frameAncestors(parent));
				return new Response(nodeToWebStream(upstream.body), { status: upstream.status, headers });
			}).pipe(Effect.withSpan("embed.proxy")),
		);
	});

/** Wraps a Node Readable (undici body or decompressor) as a Web ReadableStream with backpressure and cancel propagation. */
function nodeToWebStream(stream: Readable): ReadableStream<Uint8Array> {
	let settled = false;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			stream.on("data", (chunk: Uint8Array | string) => {
				if (settled) return;
				controller.enqueue(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk));
				if ((controller.desiredSize ?? 0) <= 0) stream.pause();
			});
			stream.once("end", () => {
				if (settled) return;
				settled = true;
				controller.close();
			});
			stream.once("error", (error) => {
				if (settled) return;
				settled = true;
				controller.error(error);
			});
		},
		pull() {
			if (!settled) stream.resume();
		},
		cancel() {
			settled = true;
			stream.destroy();
		},
	});
}

/** Decompresses an HTML upstream body when the server sent a supported encoding, or returns null for unknown encodings. */
function decodeHtmlStream(raw: Readable, encoding: string | null): Readable | null {
	const normalized = (encoding ?? "").trim().toLowerCase();
	if (!normalized || normalized === "identity") return raw;
	const transform =
		normalized === "gzip" || normalized === "x-gzip" ? createGunzip() : normalized === "br" ? createBrotliDecompress() : normalized === "deflate" ? createInflate() : null;
	if (!transform) return null;
	raw.on("error", (error) => transform.destroy(error));
	transform.on("close", () => {
		if (!raw.destroyed) raw.destroy();
	});
	return raw.pipe(transform);
}
