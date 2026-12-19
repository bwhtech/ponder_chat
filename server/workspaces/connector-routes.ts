import { type Context, Hono } from "hono";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { z } from "zod";
import type { SignedInEnv } from "../auth.ts";
import * as Auth from "../auth/Auth.ts";
import { ConnectorFailed, ConnectorProblem, describeError, NeedsSignIn } from "../mcp/errors.ts";
import * as WorkspaceConnectors from "../mcp/WorkspaceConnectors.ts";
import { limitPerPerson } from "../rate-limit.ts";
import type { Services } from "../runtime/layer.ts";
import { route } from "../runtime/route.ts";
import { validate } from "../validate.ts";
import * as Workspaces from "./Workspaces.ts";

/**
 * /api/workspaces/:id/connectors: workspace-level MCP servers.
 * Editors add, edit and remove server definitions; every member who can ask sees them,
 * authenticates their own account (OAuth or personal API key headers), refreshes tools,
 * sets their own per-tool rules and enabled state, and disconnects their own account.
 */
type Env = SignedInEnv;

const userOf = (c: Context<Env>) => c.get("user").id;
const actorOf = (c: Context<Env>): Workspaces.Actor => ({ id: c.get("user").id, email: c.get("user").email });
const workspaceOf = (c: Context<Env>) => c.req.param("id") ?? "";
const connectorOf = (c: Context<Env>) => c.req.param("connectorId") ?? "";
const limited = limitPerPerson("connector", userOf);

const headerList = z.array(z.object({ name: z.string().max(100), value: z.string().max(4_000) })).max(10);
const headerNamesList = z.array(z.string().max(100)).max(10);

const newWorkspaceConnector = z.object({
	name: z.string().trim().min(1, "Enter a name.").max(60),
	url: z.string().trim().min(1, "Enter the server URL.").max(2_000),
	transport: z.enum(["http", "sse"]).default("http"),
	auth: z.enum(["none", "headers", "oauth"]),
	headerNames: headerNamesList.optional(),
	headers: headerList.optional(),
	clientId: z.string().trim().max(500).optional(),
	clientSecret: z.string().trim().max(2_000).optional(),
});

const updateWorkspaceConnector = z.object({
	name: z.string().trim().min(1).max(60).optional(),
	headerNames: headerNamesList.optional(),
	headers: headerList.optional(),
	clientId: z.string().trim().max(500).optional(),
	clientSecret: z.string().trim().max(2_000).optional(),
});

const authenticateBody = z.object({
	headers: headerList.optional(),
});

const memberSettingsBody = z.object({
	enabled: z.boolean().optional(),
	rules: z.record(z.string(), z.enum(["allow", "ask", "off"]).nullable()).optional(),
	headers: headerList.optional(),
});

const service = <A, E>(use: (s: WorkspaceConnectors.WorkspaceConnectors["Service"]) => Effect.Effect<A, E>) =>
	WorkspaceConnectors.WorkspaceConnectors.use(use);

export const workspaceConnectorsApi = new Hono<Env>()
	.get("/:id/connectors", (c) =>
		answer(c, Effect.map(service((s) => s.list(userOf(c), workspaceOf(c))), (connectors) => ({ connectors }))),
	)

	.post("/:id/connectors", limited, validate("json", newWorkspaceConnector), (c) =>
		answer(c, Effect.map(service((s) => s.add(actorOf(c), workspaceOf(c), c.req.valid("json"))), (connector) => ({ connector })), 201),
	)

	.patch("/:id/connectors/:connectorId", validate("json", updateWorkspaceConnector), (c) =>
		answer(
			c,
			Effect.map(service((s) => s.update(actorOf(c), workspaceOf(c), connectorOf(c), c.req.valid("json"))), (connector) => ({ connector })),
		),
	)

	.delete("/:id/connectors/:connectorId", (c) =>
		answer(c, Effect.as(service((s) => s.remove(actorOf(c), workspaceOf(c), connectorOf(c))), { ok: true })),
	)

	.post("/:id/connectors/:connectorId/authenticate", limited, validate("json", authenticateBody), (c) =>
		answer(
			c,
			Effect.flatMap(Auth.appOrigin(c.req.raw.headers), (origin) =>
				service((s) => s.authenticate(userOf(c), origin, workspaceOf(c), connectorOf(c), c.req.valid("json"))),
			),
		),
	)

	.post("/:id/connectors/:connectorId/refresh", limited, (c) =>
		answer(c, Effect.map(service((s) => s.refresh(userOf(c), workspaceOf(c), connectorOf(c))), (connector) => ({ connector }))),
	)

	.patch("/:id/connectors/:connectorId/connection", validate("json", memberSettingsBody), (c) =>
		answer(
			c,
			Effect.map(service((s) => s.changeMySettings(userOf(c), workspaceOf(c), connectorOf(c), c.req.valid("json"))), (connector) => ({ connector })),
		),
	)

	.delete("/:id/connectors/:connectorId/connection", (c) =>
		answer(c, Effect.map(service((s) => s.disconnect(userOf(c), workspaceOf(c), connectorOf(c))), (connector) => ({ connector }))),
	);

function answer<T extends object, E, S extends 200 | 201 = 200>(c: Context<Env>, effect: Effect.Effect<T, E, Services>, status: S = 200 as S) {
	return route(
		c,
		effect.pipe(
			Effect.map((value) => c.json(value, status)),
			Effect.catchCause((cause) => refusal(c, cause)),
		),
	);
}

const notFoundAnswer = (c: Context<Env>, error: string) => c.json({ error }, 404);
const forbiddenAnswer = (c: Context<Env>, error: string) => c.json({ error }, 403);
const problemAnswer = (c: Context<Env>, error: string) => c.json({ error }, 400);
const failureAnswer = (c: Context<Env>, error: string) => c.json({ error }, 502);

type RefusalAnswer =
	| ReturnType<typeof notFoundAnswer>
	| ReturnType<typeof forbiddenAnswer>
	| ReturnType<typeof problemAnswer>
	| ReturnType<typeof failureAnswer>;

function refusal(c: Context<Env>, cause: Cause.Cause<unknown>): Effect.Effect<RefusalAnswer> {
	if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause as Cause.Cause<never>);
	const error = Cause.squash(cause);
	if (error instanceof Workspaces.WorkspaceNotFound) return Effect.succeed(notFoundAnswer(c, "Not found"));
	if (error instanceof Workspaces.WorkspaceRefused) return Effect.succeed(forbiddenAnswer(c, error.message));
	const zod = error instanceof ConnectorFailed ? error.cause : error;
	if (zod instanceof z.ZodError) return Effect.succeed(problemAnswer(c, zod.issues[0]?.message ?? "That request is not valid."));
	if (error instanceof ConnectorProblem) return Effect.succeed(error.reason === "not-found" ? notFoundAnswer(c, error.message) : problemAnswer(c, error.message));
	if (error instanceof NeedsSignIn) return Effect.succeed(problemAnswer(c, error.message));
	return Effect.as(Effect.logWarning("workspace connectors:", error), failureAnswer(c, describeError(error)));
}
