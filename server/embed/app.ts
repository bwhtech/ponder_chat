import { type Context, Hono } from "hono";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { DashboardLaunchBlockReason } from "../../shared/dashboards.ts";
import * as Auth from "../auth/Auth.ts";
import * as PonderConfig from "../config.ts";
import { embedOriginOf, embedSameSite } from "../config.ts";
import { describeError } from "../mcp/errors.ts";
import * as NetGuard from "../net/NetGuard.ts";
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
	launchPage,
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
 */
const UPSTREAM_TIMEOUT = "60 seconds";
const NO_BODY = new Set([101, 204, 205, 304]);

const policy = (origins: ReadonlyArray<string>) => ({ "Content-Security-Policy": frameAncestors(origins), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });

/** The frame must go back to Ponder: a page that says why to the Ponder page, or a plain 401 for a script or an API call. */
function needsPonder(c: Context, reason: DashboardLaunchBlockReason, origins: ReadonlyArray<string>, status: 401 | 404 = 401) {
	const url = new URL(c.req.url);
	if (isDocumentRequest(c.req.raw.headers, url.pathname)) return c.html(authRequiredPage(reason, origins), status, policy(origins));
	return c.text(status === 401 ? "Open this Dashboard again from Ponder." : "Not found", status, policy(origins));
}

export const embedApp = new Hono()
	.get("/_ponder/launch", (c) =>
		route(
			c,
			Effect.gen(function* () {
				const config = yield* PonderConfig.PonderConfig;
				const trusted = Auth.trustedOrigins(config.hosts);
				const opened = yield* Dashboards.Dashboards.use((dashboards) => dashboards.openLaunch(c.req.query("token") ?? ""));
				if (opened.kind === "invalid") return c.text("This link expired or was used already. Open the Dashboard again from Ponder.", 401, policy(trusted));
				if (opened.kind === "blocked") return c.html(authRequiredPage(opened.reason, [opened.parentOrigin]), 401, policy([opened.parentOrigin]));
				const embedHost = Option.getOrElse(config.embedHost, () => new URL(c.req.url).host);
				const sameSite = embedSameSite(embedHost, opened.session.parentOrigin);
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
				const trusted = Auth.trustedOrigins(config.hosts);
				if (!fromEmbedHost(c.req.raw.headers)) return c.text("This request came from another site. Open the Dashboard from Ponder.", 403, policy(trusted));
				const found = yield* openSession(sealed);
				if (Option.isNone(found)) return needsPonder(c, "needs_sign_in", trusted);
				const session = found.value;
				const parent = [session.parentOrigin];
				const access = yield* Dashboards.Dashboards.use((dashboards) => dashboards.authorizeSession(session));
				if (access.kind === "gone") return needsPonder(c, "error", parent, 404);
				if (access.kind === "blocked") return needsPonder(c, access.reason, parent);

				const requested = new URL(c.req.url);
				const target = upstreamUrl(session.frappeOrigin, `${requested.pathname}${requested.search}`);
				if (!target) return c.text("Bad request", 400, policy(parent));
				const method = c.req.method.toUpperCase();
				const init = {
					method,
					headers: upstreamHeaders(c.req.raw.headers, access.accessToken, target.host),
					body: method === "GET" || method === "HEAD" ? undefined : c.req.raw.body,
					redirect: "manual",
					duplex: "half",
				} as RequestInit;
				const fetched = yield* Effect.tryPromise({
					try: (signal) => withPeer("mcp", () => guard.fetch(target, { ...init, signal })),
					catch: (error) => error,
				}).pipe(Effect.timeout(UPSTREAM_TIMEOUT), Effect.result);
				if (Result.isFailure(fetched)) {
					yield* Effect.logWarning("embed: the Frappe site did not answer:", describeError(fetched.failure));
					return c.text("The site could not be reached. Try again.", 502, policy(parent));
				}
				const upstream = fetched.success;

				// Revoked, or not allowed for pages (scope "mcp"): the person acts in Ponder first.
				if (upstream.status === 401) {
					yield* Effect.promise(() => upstream.body?.cancel() ?? Promise.resolve());
					if (isDocumentRequest(c.req.raw.headers, requested.pathname)) return c.html(authRequiredPage("needs_sign_in", parent), 401, policy(parent));
					const headers = downstreamHeaders(upstream.headers);
					headers.set("Content-Security-Policy", frameAncestors(parent));
					return new Response(null, { status: 401, headers });
				}

				const headers = downstreamHeaders(upstream.headers);
				headers.set("Content-Security-Policy", frameAncestors(parent));
				const location = upstream.headers.get("location");
				if (upstream.status >= 300 && upstream.status < 400 && location) {
					const rewritten = embedLocation(location, target, embedOriginOf(Option.getOrElse(config.embedHost, () => requested.host)));
					if (!rewritten) {
						yield* Effect.promise(() => upstream.body?.cancel() ?? Promise.resolve());
						return c.text("This page sends you to another site, which a Dashboard can't open.", 403, policy(parent));
					}
					headers.set("location", rewritten);
				}
				if (NO_BODY.has(upstream.status) || method === "HEAD") {
					yield* Effect.promise(() => upstream.body?.cancel() ?? Promise.resolve());
					return new Response(null, { status: upstream.status, headers });
				}
				if (takesRouteScript(requested.pathname, upstream.headers.get("content-type"))) {
					const html = yield* Effect.promise(() => upstream.text());
					return new Response(withRouteScript(html, session.parentOrigin), { status: upstream.status, headers });
				}
				return new Response(upstream.body, { status: upstream.status, headers });
			}).pipe(Effect.withSpan("embed.proxy")),
		);
	});
