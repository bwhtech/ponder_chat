import { type Context, Hono } from "hono";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SignedInEnv } from "../auth.ts";
import * as Auth from "../auth/Auth.ts";
import { limitPerPerson } from "../rate-limit.ts";
import type { Services } from "../runtime/layer.ts";
import { route } from "../runtime/route.ts";
import type { FrappeSignInMessage } from "../../shared/frappe-dashboards.ts";
import { FrappeNeedsSignIn, FrappeProblem } from "./errors.ts";
import * as FrappeDashboards from "./FrappeDashboards.ts";

/**
 * /api/frappe: the Frappe sites in PONDER_FRAPPE_SITES, the person's sign-in to each, and
 * their dashboards (app.ts mounts it after the session check). The OAuth callback is
 * outside /api, at /oauth/frappe/callback, because the person's browser lands there from
 * the site's sign-in page.
 */
type Env = SignedInEnv;

const userOf = (c: Context<Env>) => c.get("user").id;
const siteOf = (c: Context<Env>) => c.req.param("site") ?? "";
const limited = limitPerPerson("frappe", userOf);

const dashboards = <A, E>(use: (service: FrappeDashboards.FrappeDashboards["Service"]) => Effect.Effect<A, E>) => FrappeDashboards.FrappeDashboards.use(use);

export const frappeApi = new Hono<Env>()
	.get("/sites", (c) =>
		answer(
			c,
			Effect.map(
				dashboards((service) => service.sites(userOf(c))),
				(sites) => ({ sites }),
			),
		),
	)

	.post("/sites/:site/sign-in", limited, (c) =>
		answer(
			c,
			Effect.flatMap(Auth.appOrigin(c.req.raw.headers), (origin) =>
				Effect.map(
					dashboards((service) => service.startSignIn(userOf(c), origin, siteOf(c))),
					(url) => ({ url }),
				),
			),
		),
	)

	.delete("/sites/:site", (c) =>
		answer(
			c,
			Effect.map(
				dashboards((service) => service.disconnect(userOf(c), siteOf(c))),
				(removed) => ({ removed }),
			),
		),
	)

	.get("/sites/:site/dashboards", limited, (c) =>
		answer(
			c,
			Effect.map(
				dashboards((service) => service.dashboards(userOf(c), siteOf(c))),
				(list) => ({ dashboards: list }),
			),
		),
	)

	.get("/sites/:site/dashboards/:name", limited, (c) =>
		answer(
			c,
			Effect.map(
				dashboards((service) => service.dashboard(userOf(c), siteOf(c), c.req.param("name") ?? "")),
				(dashboard) => ({ dashboard }),
			),
		),
	);

/** A problem the person can fix is a 400 with its sentence; anything else a 502, logged. */
function answer<T extends object, E>(c: Context<Env>, effect: Effect.Effect<T, E, Services>) {
	return route(
		c,
		effect.pipe(
			Effect.map((value) => c.json(value)),
			Effect.catchCause((cause) => refusal(c, cause)),
		),
	);
}

const problemAnswer = (c: Context<Env>, error: string) => c.json({ error }, 400);
const failureAnswer = (c: Context<Env>, error: string) => c.json({ error }, 502);

function refusal(c: Context<Env>, cause: Cause.Cause<unknown>): Effect.Effect<ReturnType<typeof problemAnswer> | ReturnType<typeof failureAnswer>> {
	if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause as Cause.Cause<never>);
	const error = Cause.squash(cause);
	if (error instanceof FrappeProblem || error instanceof FrappeNeedsSignIn) return Effect.succeed(problemAnswer(c, error.message));
	return Effect.as(Effect.logWarning("frappe:", error), failureAnswer(c, "The site did not answer. Try again."));
}

/**
 * GET /oauth/frappe/callback: the end of a sign-in to a site. The person's session must be
 * the one that started it. The page tells the page that opened it (web/frappe/sign-in.ts)
 * and closes; where the sign-in used the same tab (a phone), it goes back to Dashboards.
 */
export function frappeCallback(c: Context) {
	const query = c.req.query();
	return route(
		c,
		Effect.gen(function* () {
			const found = yield* Auth.Auth.use((auth) => auth.getSession(c.req.raw.headers));
			const session = Option.getOrUndefined(found);
			let message: FrappeSignInMessage;
			if (!session) message = failed("Sign in to Ponder first, then connect again.");
			else if (query.error) message = failed(query.error === "access_denied" ? "The sign-in was cancelled. Nothing was saved." : "The site ended the sign-in. Try again.");
			else if (!query.code || !query.state) message = failed("The sign-in came back without a code. Try again.");
			else {
				const input = { state: query.state, code: query.code };
				message = yield* dashboards((service) => service.finishSignIn(session.user.id, input)).pipe(
					Effect.map((site): FrappeSignInMessage => ({ type: "ponder:frappe-sign-in", ok: true, site })),
					Effect.catchCause((cause): Effect.Effect<FrappeSignInMessage> => {
						if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause as Cause.Cause<never>);
						const error = Cause.squash(cause);
						return Effect.as(Effect.logWarning("frappe: sign-in:", error), failed(error instanceof FrappeProblem ? error.message : "The sign-in did not finish. Try again."));
					}),
				);
			}
			return c.html(callbackPage(message), 200, { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
		}),
	);
}

const failed = (error: string): FrappeSignInMessage => ({ type: "ponder:frappe-sign-in", ok: false, error });

function callbackPage(message: FrappeSignInMessage) {
	// JSON in a script: "<" is escaped, so no value can close the script tag.
	const data = JSON.stringify(message).replace(/</g, "\\u003c");
	const back = new URLSearchParams({ dashboards: message.site ?? "", ...(message.error && { frappe_error: message.error }) });
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ponder Chat</title>
<style>body{font:15px system-ui,sans-serif;color:#555;display:grid;place-items:center;height:100vh;margin:0}</style></head>
<body><p>${message.ok ? "Connected. You can close this window." : "The sign-in did not finish. You can close this window."}</p>
<script>
const message = ${data};
try { new BroadcastChannel("ponder-frappe").postMessage(message); } catch {}
if (window.opener && !window.opener.closed) window.opener.postMessage(message, location.origin);
window.close();
setTimeout(() => location.replace("/?" + ${JSON.stringify(back.toString())}), 400);
</script></body></html>`;
}
