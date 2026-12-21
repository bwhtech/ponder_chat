import { type Context, Hono, type MiddlewareHandler } from "hono";
import * as Effect from "effect/Effect";
import icons from "lucide-static/tags.json" with { type: "json" };
import { z } from "zod";
import type { SignedInEnv } from "../../auth.ts";
import * as Auth from "../../auth/Auth.ts";
import { limitPerPerson } from "../../rate-limit.ts";
import { route } from "../../runtime/route.ts";
import { validate } from "../../validate.ts";
import type * as Workspaces from "../Workspaces.ts";
import * as Dashboards from "./Dashboards.ts";

/**
 * /api/workspaces/:id/dashboards (Dashboards.ts). As the other workspace routes: a
 * Workspace the person cannot use, or a Dashboard that is not in it, answers 404; a person
 * who can ask but not edit gets 403 with a message the page can show. Without
 * PONDER_EMBED_HOST every route here answers 404.
 *
 * :dashboardId also takes the Dashboard's slug, as the page's address has it.
 */
type Env = SignedInEnv;

const actorOf = (c: Context<Env>): Workspaces.Actor => ({ id: c.get("user").id, email: c.get("user").email });
const workspaceOf = (c: Context<Env>) => c.req.param("id") ?? "";
const dashboardOf = (c: Context<Env>) => c.req.param("dashboardId") ?? "";
const dashboards = <A, E>(use: (service: Dashboards.Dashboards["Service"]) => Effect.Effect<A, E>) => Dashboards.Dashboards.use(use);
// Each create, change of site or path, and launch asks the Frappe site. Launches have a limit of their own: opening and reloading Dashboards is far more common than editing them.
const limited = limitPerPerson("connector", (c: Context<Env>) => c.get("user").id);
const launchLimited = limitPerPerson("dashboardLaunch", (c: Context<Env>) => c.get("user").id);

/** A JSON body that fits the schema, or a 400 with the first problem. */
const body = <Schema extends z.ZodType>(schema: Schema) => validate("json", schema, { error: "Check the values and try again." });

const title = z.string().trim().min(1).max(80);
const icon = z
	.string()
	.max(40)
	.refine((name) => Object.hasOwn(icons, name), "Choose a Lucide icon.")
	.nullable()
	.optional();
const description = z.string().trim().max(500);
const sharedConnectorId = z.string().trim().min(1).max(200);
const path = z.string().trim().min(1).max(2_000);
const createBody = z.object({ title, icon, description: description.default(""), sharedConnectorId, path });
const updateBody = z.object({ title: title.optional(), icon, description: description.optional(), sharedConnectorId: sharedConnectorId.optional(), path: path.optional() });

const notFound = (_: unknown, c: Context) => c.json({ error: "Not found" }, 404);
const errors = {
	WorkspaceNotFound: notFound,
	DashboardNotFound: notFound,
	WorkspaceRefused: (error: Workspaces.WorkspaceRefused, c: Context) => c.json({ error: error.message }, 403),
	DashboardProblem: (error: Dashboards.DashboardProblem, c: Context) => c.json({ error: error.message }, 400),
} as const;

/** Without PONDER_EMBED_HOST, there are no Dashboards: a 404, as for any unknown address. */
const dashboardsOn: MiddlewareHandler<Env> = async (c, next) => {
	const on = await route(
		c,
		Dashboards.Dashboards.useSync((service) => service.enabled),
	);
	if (!on) return c.json({ error: "Not found" }, 404);
	await next();
};

export const workspaceDashboardsApi = new Hono<Env>()
	.use("/:id/dashboards", dashboardsOn)
	.use("/:id/dashboards/*", dashboardsOn)

	.post("/:id/dashboards", limited, body(createBody), (c) =>
		route(
			c,
			Effect.map(
				dashboards((service) => service.create(actorOf(c), workspaceOf(c), c.req.valid("json"))),
				(dashboard) => c.json({ dashboard }, 201),
			),
			errors,
		),
	)

	.get("/:id/dashboards/:dashboardId", (c) =>
		route(
			c,
			Effect.map(
				dashboards((service) => service.get(actorOf(c).id, workspaceOf(c), dashboardOf(c))),
				(dashboard) => c.json({ dashboard }),
			),
			errors,
		),
	)

	.patch("/:id/dashboards/:dashboardId", limited, body(updateBody), (c) =>
		route(
			c,
			Effect.map(
				dashboards((service) => service.update(actorOf(c), workspaceOf(c), dashboardOf(c), c.req.valid("json"))),
				(dashboard) => c.json({ dashboard }),
			),
			errors,
		),
	)

	// The Workspace's chats stay as they are.
	.delete("/:id/dashboards/:dashboardId", (c) =>
		route(
			c,
			Effect.map(
				dashboards((service) => service.remove(actorOf(c), workspaceOf(c), dashboardOf(c))),
				() => c.json({ ok: true as const }),
			),
			errors,
		),
	)

	// A launch URL for the frame, good once for 60 seconds, or why the Dashboard can't open for this person now (200 either way).
	.post("/:id/dashboards/:dashboardId/launch", launchLimited, (c) =>
		route(
			c,
			Effect.flatMap(Auth.appOrigin(c.req.raw.headers), (origin) =>
				Effect.map(
					dashboards((service) => service.launch(actorOf(c).id, workspaceOf(c), dashboardOf(c), origin, c.get("sessionId"))),
					(launch) => c.json(launch, 200, { "Cache-Control": "no-store" }),
				),
			),
			errors,
		),
	);
