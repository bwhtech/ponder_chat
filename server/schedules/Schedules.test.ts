/**
 * Schedules through their HTTP routes (routes.ts), on a real Postgres (TEST_DATABASE_URL),
 * in a schema of their own that the last step drops: making, reading, changing, pausing,
 * resuming and deleting a schedule, each only by its owner. The routes run behind a
 * stand-in for the session check of app.ts, which takes the person from a header.
 */
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import { Hono } from "hono";
import type { ScheduleView } from "../../shared/schedules.ts";
import type { SignedInEnv } from "../auth.ts";
import { jsonBody } from "../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedules_${tag}`;
useTestSchema(schema);

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const Runs = await import("../telemetry/Runs.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const ConnectorStore = await import("../mcp/ConnectorStore.ts");
const Invites = await import("../people/Invites.ts");
const Teams = await import("../teams/Teams.ts");
const Settings = await import("../settings/Settings.ts");
const Schedules = await import("./Schedules.ts");
const { schedulesApi } = await import("./routes.ts");
const { workspacesApi } = await import("../workspaces/routes.ts");

const who = { ana: `ana-${tag}`, bob: `bob-${tag}` } as const;
type Who = keyof typeof who;

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/schedules", schedulesApi)
	.route("/api/workspaces", workspacesApi);

type One = { schedule: ScheduleView };
type List = { schedules: ScheduleView[]; timezone: string | null };
type Refusal = { error: string };

async function call<Body = unknown>(person: Who, method: string, path: string, json?: unknown): Promise<{ status: number; body: Body }> {
	const headers: Record<string, string> = { "x-test-user": who[person] };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, body: await jsonBody<Body>(response) };
}
const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

/** A schedule's fields, with any changed. */
const digest = (changes: Record<string, unknown> = {}) => ({
	title: "Morning digest",
	prompt: "Summarise the top three AI news stories of the last day, with links.",
	model: "auto",
	web: "search",
	workspaceId: null,
	rule: { freq: "daily", hour: 7, minute: 0 },
	timezone: "Asia/Kolkata",
	notify: "every_run",
	includeReplyEmail: false,
	...changes,
});

async function create(person: Who, changes: Record<string, unknown> = {}) {
	const answer = await call<One>(person, "POST", "/api/schedules", digest(changes));
	assert.strictEqual(answer.status, 201, JSON.stringify(answer.body));
	return answer.body.schedule;
}

describe.skipIf(!base)("Schedules", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const person of Object.keys(who) as Who[]) {
					yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${`${person}-${tag}@example.invalid`}, 'user')`;
				}
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				yield* Invites.Invites.use((invites) => invites.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				yield* Schedules.Schedules.use((schedules) => schedules.migrate);
				// Twice, without a change.
				yield* Schedules.Schedules.use((schedules) => schedules.migrate);
			}),
		);
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("makes the tables, with their indexes and vacuum settings", async () => {
		const indexes = await database((sql) => sql<{ name: string }>`select indexname as name from pg_indexes where schemaname = ${schema} order by indexname`);
		const names = indexes.map((index) => index.name);
		for (const name of ["idx_schedules_due", "idx_schedules_owner", "idx_schedule_runs_schedule", "idx_schedule_runs_inflight", "idx_threads_schedule"]) {
			assert.include(names, name);
		}
		const options = await database(
			(sql) => sql<{ name: string; options: string[] }>`select relname as name, reloptions as options from pg_class c join pg_namespace n on n.oid = c.relnamespace
				where n.nspname = ${schema} and relname in ('schedules', 'schedule_runs') order by relname`,
		);
		assert.deepStrictEqual(options, [
			{ name: "schedule_runs", options: ["autovacuum_vacuum_scale_factor=0.05"] },
			{ name: "schedules", options: ["autovacuum_vacuum_scale_factor=0.05"] },
		]);
	});

	it("makes a schedule with its next run, and lists it for its owner only", async () => {
		const made = await create("ana");
		assert.deepInclude(made, { title: "Morning digest", web: "search", timezone: "Asia/Kolkata", enabled: true, pausedReason: null, lastRunStatus: null });
		assert.deepStrictEqual(made.rule, { freq: "daily", hour: 7, minute: 0 });
		// 7:00 in Kolkata is 01:30 UTC, within the next day.
		const next = new Date(made.nextRunAt!);
		assert.strictEqual(next.toISOString().slice(11), "01:30:00.000Z");
		assert.isTrue(next.getTime() > Date.now() && next.getTime() <= Date.now() + 24 * 3600_000);

		const ana = await call<List>("ana", "GET", "/api/schedules");
		assert.include(ana.body.schedules.map((schedule) => schedule.id), made.id);
		const bob = await call<List>("bob", "GET", "/api/schedules");
		assert.notInclude(bob.body.schedules.map((schedule) => schedule.id), made.id);

		assert.strictEqual((await call<One>("ana", "GET", `/api/schedules/${made.id}`)).body.schedule.id, made.id);
		assert.strictEqual((await call<Refusal>("bob", "GET", `/api/schedules/${made.id}`)).status, 404);
	});

	it("refuses a time that has passed, research, an empty week and a zone that is not IANA", async () => {
		const refused = async (changes: Record<string, unknown>) => {
			const answer = await call<Refusal>("ana", "POST", "/api/schedules", digest(changes));
			assert.strictEqual(answer.status, 400, JSON.stringify(changes));
			return answer.body.error;
		};
		assert.strictEqual(await refused({ rule: { freq: "once", runAt: "2020-01-01T09:00" } }), "That time has passed. Pick a time in the future.");
		await refused({ web: "research" });
		await refused({ rule: { freq: "weekly", byweekday: [], hour: 9, minute: 0 } });
		await refused({ timezone: "+05:30" });
		await refused({ title: "  " });
	});

	it("remembers the person's browser time zone once, and gives it with the list", async () => {
		await create("bob", { timezone: "Europe/London", browserTimezone: "America/New_York" });
		assert.strictEqual((await call<List>("bob", "GET", "/api/schedules")).body.timezone, "America/New_York");
		// Set already: a later browser's zone does not replace it.
		await create("bob", { browserTimezone: "Asia/Kolkata" });
		assert.strictEqual((await call<List>("bob", "GET", "/api/schedules")).body.timezone, "America/New_York");
	});

	it("previews the chat's new schedule: the zone it would use, and its next run", async () => {
		type Preview = { preview: { timezone: string; timezoneSource: string; nextRunAt: string | null } };
		const given = await call<Preview>("ana", "POST", "/api/schedules/preview", { rule: { freq: "daily", hour: 7, minute: 0 }, timezone: "Asia/Kolkata" });
		assert.strictEqual(given.status, 200, JSON.stringify(given.body));
		assert.deepInclude(given.body.preview, { timezone: "Asia/Kolkata", timezoneSource: "given" });
		assert.strictEqual(new Date(given.body.preview.nextRunAt!).toISOString().slice(11), "01:30:00.000Z");
		const passed = await call<Preview>("ana", "POST", "/api/schedules/preview", { rule: { freq: "once", runAt: "2020-01-01T09:00" }, timezone: "UTC" });
		assert.isNull(passed.body.preview.nextRunAt);
		assert.strictEqual((await call("ana", "POST", "/api/schedules/preview", { rule: { freq: "daily", hour: 7, minute: 0 }, timezone: "+05:30" })).status, 400);
	});

	it("previews a chat's schedule with no zone in the browser's zone, and keeps it as the person's", async () => {
		type Preview = { preview: { timezone: string; timezoneSource: string } };
		const preview = await call<Preview>("ana", "POST", "/api/schedules/preview", { rule: { freq: "daily", hour: 7, minute: 0 }, browserTimezone: "Asia/Kolkata" });
		assert.deepInclude(preview.body.preview, { timezone: "Asia/Kolkata", timezoneSource: "saved" });
		assert.strictEqual((await call<List>("ana", "GET", "/api/schedules")).body.timezone, "Asia/Kolkata");
	});

	it("changes a schedule, and moves its next run when its rule or zone changes", async () => {
		const made = await create("ana");
		const changed = await call<One>("ana", "PATCH", `/api/schedules/${made.id}`, {
			title: "Weekly digest",
			rule: { freq: "weekly", byweekday: [1], hour: 9, minute: 0 },
			timezone: "Europe/London",
			notify: "failures_only",
			includeReplyEmail: true,
		});
		assert.strictEqual(changed.status, 200, JSON.stringify(changed.body));
		const schedule = changed.body.schedule;
		assert.deepInclude(schedule, { title: "Weekly digest", timezone: "Europe/London", notify: "failures_only", includeReplyEmail: true });
		const next = new Date(schedule.nextRunAt!);
		// Monday 9:00 in London: 9:00 UTC in winter, 8:00 in summer.
		assert.strictEqual(next.getUTCDay(), 1);
		assert.include(["08:00:00.000Z", "09:00:00.000Z"], next.toISOString().slice(11));

		assert.strictEqual((await call<Refusal>("bob", "PATCH", `/api/schedules/${made.id}`, { title: "Mine now" })).status, 404);
		assert.strictEqual((await call<One>("ana", "GET", `/api/schedules/${made.id}`)).body.schedule.title, "Weekly digest");
	});

	it("pauses with no next run, and resumes with a fresh one, its pause reason and failures cleared", async () => {
		const made = await create("ana");
		const paused = await call<One>("ana", "PATCH", `/api/schedules/${made.id}`, { enabled: false });
		assert.deepInclude(paused.body.schedule, { enabled: false, nextRunAt: null });

		// As Ponder pauses a failing schedule (#105): a reason and a count.
		await database((sql) => sql`update schedules set paused_reason = 'Its connector needs sign-in.', consecutive_failures = 3 where id = ${made.id}`);
		assert.strictEqual((await call<One>("ana", "GET", `/api/schedules/${made.id}`)).body.schedule.pausedReason, "Its connector needs sign-in.");

		const resumed = await call<One>("ana", "PATCH", `/api/schedules/${made.id}`, { enabled: true });
		assert.deepInclude(resumed.body.schedule, { enabled: true, pausedReason: null });
		assert.isNotNull(resumed.body.schedule.nextRunAt);
		const [row] = await database((sql) => sql<{ failures: number }>`select consecutive_failures as failures from schedules where id = ${made.id}`);
		assert.strictEqual(row?.failures, 0);
	});

	it("will not resume a one-time schedule whose time has passed", async () => {
		const made = await create("ana", { rule: { freq: "once", runAt: "2099-01-01T09:00" } });
		await database((sql) => sql`update schedules set rule = ${sql.json({ freq: "once", runAt: "2020-01-01T09:00" })}, enabled = false, next_run_at = null where id = ${made.id}`);
		const answer = await call<Refusal>("ana", "PATCH", `/api/schedules/${made.id}`, { enabled: true });
		assert.strictEqual(answer.status, 400);
		assert.strictEqual(answer.body.error, "That time has passed. Pick a time in the future.");
	});

	it("runs in a workspace only that the person can use", async () => {
		const workspace = await call<{ workspace: { id: string } }>("ana", "POST", "/api/workspaces", { name: `Notes ${tag}` });
		const id = workspace.body.workspace.id;
		assert.strictEqual((await create("ana", { workspaceId: id })).workspaceId, id);
		const refused = await call<Refusal>("bob", "POST", "/api/schedules", digest({ workspaceId: id }));
		assert.strictEqual(refused.status, 400);
		assert.strictEqual(refused.body.error, "This workspace was not found.");
	});

	it("deletes only the owner's schedule, and leaves the chats it made", async () => {
		const made = await create("ana");
		const threadId = `thread-${tag}`;
		await database((sql) => sql`insert into threads (id, owner, title, schedule_id, unread) values (${threadId}, ${who.ana}, 'Morning digest · 6 Dec', ${made.id}, true)`);
		await database((sql) => sql`insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, status) values (${`run-${tag}`}, ${made.id}, now(), ${threadId}, 'done')`);
		assert.strictEqual((await call<One>("ana", "GET", `/api/schedules/${made.id}`)).body.schedule.lastRunStatus, "done");

		assert.strictEqual((await call<Refusal>("bob", "DELETE", `/api/schedules/${made.id}`)).status, 404);
		assert.strictEqual((await call("ana", "DELETE", `/api/schedules/${made.id}`)).status, 200);
		assert.strictEqual((await call<Refusal>("ana", "GET", `/api/schedules/${made.id}`)).status, 404);
		assert.strictEqual((await call<Refusal>("ana", "DELETE", `/api/schedules/${made.id}`)).status, 404);

		const threads = await database((sql) => sql<{ id: string }>`select id from threads where id = ${threadId}`);
		assert.deepStrictEqual(threads, [{ id: threadId }]);
		const runs = await database((sql) => sql<{ id: string }>`select id from schedule_runs where schedule_id = ${made.id}`);
		assert.deepStrictEqual(runs, []);
	});
});
