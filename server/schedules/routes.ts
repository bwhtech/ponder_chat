import { type Context, Hono } from "hono";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { isTimeZone, SCHEDULE_NOTIFY, SCHEDULE_WEB_MODES } from "../../shared/schedules.ts";
import type { SignedInEnv } from "../auth.ts";
import { route } from "../runtime/route.ts";
import { validate } from "../validate.ts";
import type * as Workspaces from "../workspaces/Workspaces.ts";
import { runNow, type Outcome } from "./run.ts";
import * as Schedules from "./Schedules.ts";
import { schedulePreview } from "./tool-steps.ts";

/**
 * /api/schedules: the signed-in person's own schedules (Schedules.ts), for Settings →
 * Schedules. Another person's schedule answers 404. The body's shape is checked here;
 * the rule and the zone are checked again by the service, which says what is wrong.
 *
 * `browserTimezone` is the zone of the person's browser. The first one is kept as theirs
 * (users.timezone), for the next schedule's default and the chat's tool.
 */
type Env = SignedInEnv;

const ownerOf = (c: Context<Env>) => c.get("user").id;
const schedules = <A, E>(use: (service: Schedules.Schedules["Service"]) => Effect.Effect<A, E>) => Schedules.Schedules.use(use);

const hour = z.number().int().min(0).max(23);
const minute = z.number().int().min(0).max(59);
const until = z.string().max(10).optional();
const rule = z.discriminatedUnion("freq", [
	z.object({ freq: z.literal("once"), runAt: z.string().max(16) }),
	z.object({ freq: z.literal("hourly"), minute, until }),
	z.object({ freq: z.literal("daily"), hour, minute, until }),
	z.object({ freq: z.literal("weekly"), byweekday: z.array(z.number().int().min(0).max(6)).min(1).max(7), hour, minute, until }),
	z.object({ freq: z.literal("monthly"), bymonthday: z.number().int().min(1).max(31), hour, minute, until }),
]);
const fields = {
	title: z.string().trim().min(1).max(120),
	prompt: z.string().trim().min(1).max(8000),
	model: z.string().min(1).max(200),
	web: z.enum(SCHEDULE_WEB_MODES),
	workspaceId: z.string().max(100).nullable(),
	rule,
	timezone: z.string().max(100),
	notify: z.enum(SCHEDULE_NOTIFY),
	includeReplyEmail: z.boolean(),
};
const browserTimezone = z.string().max(100).optional();
const createBody = z.object({ ...fields, browserTimezone });
const updateBody = z.object({ ...z.object(fields).partial().shape, enabled: z.boolean().optional(), browserTimezone });
/** The runs a page of history has, unless the query says. */
const RUNS_PAGE = 20;
const runsPage = z.object({
	limit: z.coerce.number().int().min(1).max(Schedules.MAX_RUNS_PAGE).optional(),
	offset: z.coerce.number().int().min(0).max(100_000).optional(),
});
const previewBody = z.object({ rule, timezone: z.string().max(100).refine(isTimeZone).optional(), browserTimezone });

/** A JSON body that fits the schema, or a 400 with the first problem. */
const body = <Schema extends z.ZodType>(schema: Schema) => validate("json", schema, { error: "Check the values and try again." });

const notFound = (_: Schedules.ScheduleNotFound, c: Context) => c.json({ error: "Not found" }, 404);
const invalid = (error: Schedules.InvalidSchedule | Schedules.ScheduleLimitReached | Workspaces.WorkspaceNotFound, c: Context) => c.json({ error: error.message }, 400);
/** An admin turned Schedules off. */
const disabled = (error: Schedules.SchedulesDisabled, c: Context) => c.json({ error: error.message }, 403);

/** Keeps the browser's zone as the person's, when they have none yet. */
const rememberZone = (owner: string, zone: string | undefined) => (zone ? schedules((service) => service.saveUserTimezone(owner, zone)) : Effect.void);

export const schedulesApi = new Hono<Env>()
	// The list, and the person's zone for a new schedule's default (null before their first).
	.get("/", (c) =>
		route(
			c,
			Effect.map(
				Effect.all([schedules((service) => service.list(ownerOf(c))), schedules((service) => service.userTimezone(ownerOf(c)))]),
				([list, timezone]) => c.json({ schedules: list, timezone: Option.getOrNull(timezone) }),
			),
		),
	)

	// What the chat's create_schedule would save, for its approval card (web/schedules/approval.ts): the zone it would use, and the next run.
	.post("/preview", body(previewBody), (c) => {
		const { browserTimezone, ...input } = c.req.valid("json");
		return route(
			c,
			rememberZone(ownerOf(c), browserTimezone).pipe(
				Effect.andThen(schedulePreview(ownerOf(c), input)),
				Effect.map((preview) => c.json({ preview })),
			),
		);
	})

	.post("/", body(createBody), (c) => {
		const { browserTimezone, ...input } = c.req.valid("json");
		return route(
			c,
			schedules((service) => service.create(ownerOf(c), input)).pipe(
				Effect.tap(() => rememberZone(ownerOf(c), browserTimezone)),
				Effect.map((schedule) => c.json({ schedule }, 201)),
			),
			{ SchedulesDisabled: disabled, ScheduleLimitReached: invalid, InvalidSchedule: invalid, WorkspaceNotFound: invalid },
		);
	})

	// The schedule, with a page of its runs, newest first: `offset` from the page before's `nextOffset`.
	.get("/:id", validate("query", runsPage), (c) => {
		const id = c.req.param("id");
		const { limit = RUNS_PAGE, offset = 0 } = c.req.valid("query");
		return route(
			c,
			Effect.map(
				Effect.all([schedules((service) => service.get(id, ownerOf(c))), schedules((service) => service.runs(id, ownerOf(c), { limit, offset }))]),
				([schedule, page]) => c.json({ schedule, runs: page.runs, nextOffset: page.nextOffset }),
			),
			{ ScheduleNotFound: notFound },
		);
	})

	// Any field; `enabled` pauses (false) or resumes (true).
	.patch("/:id", body(updateBody), (c) => {
		const { browserTimezone, ...changes } = c.req.valid("json");
		return route(
			c,
			schedules((service) => service.update(c.req.param("id"), ownerOf(c), changes)).pipe(
				Effect.tap(() => rememberZone(ownerOf(c), browserTimezone)),
				Effect.map((schedule) => c.json({ schedule })),
			),
			{ ScheduleNotFound: notFound, InvalidSchedule: invalid, WorkspaceNotFound: invalid },
		);
	})

	// Run now: the run starts at once, in a new chat. Refused (403) while an admin has Schedules off. One that can't start says why:
	// out of credits (402), too many replies going (429), or what is gone, and the schedule paused (400).
	.post("/:id/run", (c) =>
		route(
			c,
			Effect.map(runNow(c.req.param("id"), ownerOf(c)), (outcome: Outcome) => {
				switch (outcome.status) {
					case "started":
						return c.json({ run: { threadId: outcome.threadId, status: outcome.status } }, 201);
					case "skipped_credits":
						return c.json({ error: outcome.error }, 402);
					case "skipped_busy":
						return c.json({ error: outcome.error }, 429);
					case "failed":
						return c.json({ error: `Paused: ${outcome.error}` }, 400);
				}
			}),
			{ ScheduleNotFound: notFound, SchedulesDisabled: disabled },
		),
	)

	// The chats its runs opened stay.
	.delete("/:id", (c) =>
		route(c, Effect.map(schedules((service) => service.remove(c.req.param("id"), ownerOf(c))), () => c.json({ ok: true })), { ScheduleNotFound: notFound }),
	);
