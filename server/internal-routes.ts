import { Hono } from "hono";
import type { BlankEnv } from "hono/types";
import { createMiddleware } from "hono/factory";
import * as Effect from "effect/Effect";
import { z } from "zod";
import * as Branding from "./branding/Branding.ts";
import * as InternalControl from "./internal-control.ts";
import { route } from "./runtime/route.ts";
import { validate } from "./validate.ts";

/**
 * The routes that ponder-ops calls on 127.0.0.1 (internal-control.ts). They are outside
 * /api, so no session is needed: /_internal/* needs PONDER_OPS_INTERNAL_SECRET instead.
 * Caddy answers 404 for /_internal/* and /health/deep (deploy/Caddyfile), so only the
 * machine itself reaches them.
 */

/** What a person who sends a message while the server drains reads. Plain text: the chat transport shows it as the error. */
export const DRAINING_MESSAGE = drainingMessage(Branding.DEFAULT_APP_NAME);

export function drainingMessage(appName: string) {
	return `${appName} is updating — try again in a moment.`;
}

const access = createMiddleware<BlankEnv>(async (c, next) => {
	const answer = await route(
		c,
		InternalControl.InternalControl.use((control) => Effect.succeed(control.access(c.req.raw.headers))),
	);
	if (answer === "off") return c.json({ error: "Internal control is not set up." }, 403);
	if (answer === "denied") return c.json({ error: "Unauthorized" }, 401);
	await next();
});

const drainBody = z.object({ draining: z.boolean() });

export const internalRoutes = new Hono()
	// Before the routes, so a request without the secret is refused before its body is read.
	.use("/_internal/*", access)

	.get("/_internal/status", (c) =>
		route(
			c,
			Effect.map(
				InternalControl.InternalControl.use((control) => control.status),
				(status) => c.json(status),
			),
		),
	)

	// Drain mode: new messages are refused, and replies that run go on to their end. Gives the runs still going.
	.post("/_internal/drain", validate("json", drainBody), (c) => {
		const { draining } = c.req.valid("json");
		return route(
			c,
			Effect.gen(function* () {
				const control = yield* InternalControl.InternalControl;
				yield* control.setDraining(draining);
				yield* Effect.log(`ops: drain mode ${draining ? "on" : "off"}`);
				const status = yield* control.status;
				return c.json({ draining: status.draining, activeRuns: status.activeRuns });
			}),
		);
	})

	// For ponder-ops after a restart: 503 until the database answers, the web build is there and this process runs the workflow worker.
	// /health stays as it was, for the uptime checks.
	.get("/health/deep", (c) =>
		route(
			c,
			Effect.map(
				InternalControl.InternalControl.use((control) => control.deepHealth),
				(health) => c.json(health, health.ok ? 200 : 503),
			),
		),
	);

/**
 * First on POST /api/chat: while the server drains, a new message is refused with 503. Streams,
 * threads and sign-in are not touched. An admitted chat counts as an active run until its
 * start ends (its thread_runs row is written, or it was refused), so a drain that begins
 * while it starts still waits for it (InternalControl.admitChat).
 */
export const admitChat = createMiddleware<BlankEnv>(async (c, next) => {
	const admitted = await route(
		c,
		InternalControl.InternalControl.use((control) => control.admitChat),
	);
	if (!admitted) {
		const appName = await route(c, Branding.currentAppName);
		return c.text(drainingMessage(appName), 503, { "Retry-After": "5" });
	}
	try {
		await next();
	} finally {
		await route(
			c,
			InternalControl.InternalControl.use((control) => control.releaseChat),
		);
	}
});
