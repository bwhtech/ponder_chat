/**
 * The chat's schedule tools (tools.ts): list_schedules reads the person's own schedules,
 * and create_schedule waits for the person's approval, then saves one (tool-steps.ts).
 * The checks and the approval card's words need no database; the steps run on a real
 * Postgres (TEST_DATABASE_URL), in a schema of their own that the last step drops.
 */
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ConnectionError, SqlError } from "effect/sql/SqlError";
import { cadenceText, zonedRunText, type ScheduleRule } from "../../shared/schedules.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";
import { builtinTools } from "../tools/test-builtins.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import type { ToolsTurn } from "../workflow/reply-tools.ts";
import * as Schedules from "./Schedules.ts";
import { CREATE_SCHEDULE, LIST_SCHEDULES, type CreateScheduleInput } from "./tools.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedule_tools_${tag}`;
useTestSchema(schema);

const turn: ToolsTurn = {
	threadId: "t1",
	owner: "ana",
	python: false,
	web: "off",
	catalog: { connectors: [], tools: [], leftOut: 0 },
	skills: [],
	trustedPages: [],
	sources: false,
	sourcesOnly: false,
};
/** What a reply does with one call. */
const plan = (toolName: string, input: unknown, approved = false) =>
	ToolRegistry.ToolRegistry.use((registry) => registry.planCalls(turn, [{ type: "tool-call", toolCallId: "call-1", toolName, input }], [], approved)).pipe(
		Effect.map(([planned]) => planned!),
	);
const guidance = Effect.map(
	ToolRegistry.ToolRegistry.use((registry) => registry.setupForTurn(turn, "Acme Chat")),
	(setup) => setup.guidance.find((block) => block.includes("Schedule"))!,
);
const digest = (changes: Record<string, unknown> = {}) => ({
	title: "Weekly AI digest",
	prompt: "Summarise the top three AI news stories of the past week, with links.",
	rule: { freq: "weekly", byweekday: [1], hour: 19, minute: 0 },
	...changes,
});

describe("create_schedule and list_schedules", () => {
	it.effect("lists without asking, and asks before it creates", () =>
		Effect.gen(function* () {
			const listed = yield* plan(LIST_SCHEDULES, {});
			assert.deepNestedInclude(listed, { ask: false, "step.name": LIST_SCHEDULES, "step.once": false });
			assert.isTrue((yield* plan(CREATE_SCHEDULE, digest())).ask);
			const { approvable } = yield* ToolRegistry.ToolRegistry.use((registry) => registry.setupForTurn(turn, "Acme Chat"));
			assert.include(approvable, CREATE_SCHEDULE);
			assert.notInclude(approvable, LIST_SCHEDULES);
		}).pipe(Effect.provide(builtinTools())),
	);

	it.effect("once approved runs in a step that never runs again, with the input as given", () =>
		Effect.gen(function* () {
			const input = digest({ timezone: "Asia/Kolkata", includeReplyEmail: true });
			assert.deepNestedInclude(yield* plan(CREATE_SCHEDULE, input, true), { ask: false, step: { tool: "builtin", name: CREATE_SCHEDULE, input, once: true, approved: true } });
		}).pipe(Effect.provide(builtinTools())),
	);

	it.effect("refuses research, a zone that is not IANA, and a rule that can't run, before it asks", () =>
		Effect.gen(function* () {
			for (const changes of [
				{ web: "research" },
				{ includeReplyEmail: "yes" },
				{ timezone: "+05:30" },
				{ timezone: "Mars/Olympus" },
				{ rule: { freq: "weekly", byweekday: [], hour: 9, minute: 0 } },
				{ rule: { freq: "daily", hour: 25, minute: 0 } },
				{ rule: { freq: "once", runAt: "next Monday" } },
				{ rule: { freq: "yearly", month: 1 } },
				{ title: "" },
			]) {
				const planned = yield* plan(CREATE_SCHEDULE, digest(changes));
				assert.isTrue(!planned.ask && "outcome" in planned && planned.outcome.failed, JSON.stringify(changes));
			}
		}).pipe(Effect.provide(builtinTools())),
	);

	it.effect("tells the model to write a prompt that stands alone, about zones, and where to change one, and not to talk about credits", () =>
		Effect.gen(function* () {
			const text = yield* guidance;
			for (const words of ["self-contained", "time zone", "includeReplyEmail", "Settings → Schedules", "Schedule", "Acme Chat"]) assert.include(text, words);
			assert.notInclude(text, "Ponder");
			assert.notInclude(text.toLowerCase(), "trigger");
			assert.notInclude(text.toLowerCase(), "credits");
		}).pipe(Effect.provide(builtinTools())),
	);

	it.effect("tells the model only of the Tool that an admin left on", () =>
		Effect.gen(function* () {
			const without = (off: string) => guidance.pipe(Effect.provide(builtinTools({ policies: [{ toolName: off, enabled: false }] })));
			const listOnly = yield* without(CREATE_SCHEDULE);
			assert.include(listOnly, LIST_SCHEDULES);
			assert.notInclude(listOnly, CREATE_SCHEDULE);
			const createOnly = yield* without(LIST_SCHEDULES);
			assert.include(createOnly, CREATE_SCHEDULE);
			assert.notInclude(createOnly, LIST_SCHEDULES);
		}),
	);

	it.effect("gives a refusal to the model, and lets the database's failure fail the step", () =>
		Effect.gen(function* () {
			const create = (failure: Schedules.SchedulesDisabled | SqlError) =>
				ToolRegistry.ToolRegistry.use((registry) =>
					registry.executeStep(
						{ tool: "builtin", name: CREATE_SCHEDULE, input: digest({ timezone: "Asia/Kolkata" }), once: true, approved: true },
						{ owner: "ana", threadId: "t1", toolCallId: "call-1" },
					),
				).pipe(Effect.provide(builtinTools({ schedules: Layer.mock(Schedules.Schedules)({ create: () => Effect.fail(failure) }) })));
			const disabled = new Schedules.SchedulesDisabled();
			assert.deepStrictEqual(yield* create(disabled), { ok: false, output: disabled.message });
			const down = new SqlError({ reason: new ConnectionError({ cause: new Error("db down"), message: "db down" }) });
			assert.strictEqual((yield* Effect.exit(create(down)))._tag, "Failure");
		}),
	);

	it.effect("lists for the reply's own person, and fails the step when the database does, so that it runs again", () =>
		Effect.gen(function* () {
			const list = (schedules: Partial<Schedules.Schedules["Service"]>) =>
				ToolRegistry.ToolRegistry.use((registry) =>
					registry.executeStep({ tool: "builtin", name: LIST_SCHEDULES, input: {}, once: false, approved: false }, { owner: "ana", threadId: "t1", toolCallId: "call-1" }),
				).pipe(Effect.provide(builtinTools({ schedules: Layer.mock(Schedules.Schedules)(schedules) })));
			const zones: Record<string, string> = { ana: "Asia/Kolkata" };
			const listed = yield* list({ list: () => Effect.succeed([]), userTimezone: (owner) => Effect.succeed(Option.fromUndefinedOr(zones[owner])) });
			assert.deepNestedInclude(listed, { ok: true, "output.schedules": [], "output.timezone": "Asia/Kolkata" });
			const down = new SqlError({ reason: new ConnectionError({ cause: new Error("db down"), message: "db down" }) });
			assert.strictEqual((yield* Effect.exit(list({ list: () => Effect.fail(down) })))._tag, "Failure");
		}),
	);
});

describe("the approval card's summary", () => {
	const weekly: ScheduleRule = { freq: "weekly", byweekday: [1], hour: 19, minute: 0 };
	// Monday 7 Dec 2026, 7:00 PM in Kolkata.
	const next = "2026-12-07T13:30:00.000Z";

	it("names the run's time in the schedule's own zone", () => {
		assert.strictEqual(zonedRunText(next, "Asia/Kolkata"), "Mon 7 Dec, 7:00 PM");
		assert.strictEqual(zonedRunText(next, "UTC"), "Mon 7 Dec, 1:30 PM");
	});

	it("says when and where, and nothing else", () => {
		assert.strictEqual(cadenceText(weekly, "Asia/Kolkata"), "Every Monday at 7:00 PM · Asia/Kolkata");
		assert.strictEqual(cadenceText({ freq: "daily", hour: 7, minute: 0 }, "America/New_York"), "Every day at 7:00 AM · America/New York");
		assert.strictEqual(cadenceText({ freq: "monthly", bymonthday: 31, hour: 9, minute: 30 }, "UTC"), "Every month on the 31st (or the month's last day) at 9:30 AM · UTC");
		assert.strictEqual(cadenceText({ freq: "once", runAt: "2026-12-24T18:00" }, "Europe/London"), "Once, on 24 Dec 2026 at 6:00 PM · Europe/London");
		assert.strictEqual(cadenceText({ freq: "hourly", minute: 15 }, "UTC"), "Every hour at 15 past · UTC");
	});
});

describe.skipIf(!base)("the schedule tools' steps", () => {
	const who = { ana: `ana-${tag}`, bob: `bob-${tag}`, cy: `cy-${tag}` } as const;
	let runPromise: (typeof import("../runtime/runtime.ts"))["runPromise"];
	let dispose: (typeof import("../runtime/runtime.ts"))["dispose"];
	let Steps: typeof import("./tool-steps.ts");
	const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));
	const create = (owner: string, input: Record<string, unknown>) => runPromise(Steps.createScheduleFromChat(owner, input as CreateScheduleInput));
	const refusal = (owner: string, input: Record<string, unknown>) =>
		runPromise(
			Steps.createScheduleFromChat(owner, input as CreateScheduleInput).pipe(
				Effect.flip,
				Effect.map((error) => error.message),
			),
		);

	beforeAll(async () => {
		({ runPromise, dispose } = await import("../runtime/runtime.ts"));
		const Threads = await import("../threads/Threads.ts");
		const AdminEvents = await import("../admin/AdminEvents.ts");
		const Runs = await import("../telemetry/Runs.ts");
		const Workspaces = await import("../workspaces/Workspaces.ts");
		const ConnectorStore = await import("../mcp/ConnectorStore.ts");
		const Invites = await import("../people/Invites.ts");
		const Teams = await import("../teams/Teams.ts");
		const Schedules = await import("./Schedules.ts");
		const Settings = await import("../settings/Settings.ts");
		Steps = await import("./tool-steps.ts");
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const [name, id] of Object.entries(who)) yield* sql`insert into users (id, name, email, role) values (${id}, ${name}, ${`${id}@example.invalid`}, 'user')`;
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
			}),
		);
		await database((sql) => sql`update users set timezone = 'Asia/Kolkata' where id = ${who.ana}`);
	});

	afterAll(async () => {
		await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("creates the schedule in the person's saved zone, and says where to change it", async () => {
		const made = await create(who.ana, digest());
		assert.deepInclude(made, { title: "Weekly AI digest", cadence: "Every Monday at 7:00 PM", timezone: "Asia/Kolkata" });
		assert.include(made.manage, "Settings → Schedules");
		const next = new Date(made.nextRunAt!);
		// Monday 7:00 PM in Kolkata is 13:30 UTC on Monday.
		assert.strictEqual(next.getUTCDay(), 1);
		assert.strictEqual(next.toISOString().slice(11), "13:30:00.000Z");

		const [row] = await database(
			(sql) =>
				sql<{
					model: string;
					web: string;
					notify: string;
					include_reply_email: boolean;
					workspace_id: string | null;
				}>`select model, web, notify, include_reply_email, workspace_id from schedules where id = ${made.id} and owner = ${who.ana}`,
		);
		assert.deepStrictEqual(row, { model: "openrouter/auto", web: "off", notify: "every_run", include_reply_email: false, workspace_id: null });
		assert.isFalse(made.includeReplyEmail);
	});

	it("saves includeReplyEmail only when every_run emails are on", async () => {
		const included = await create(who.ana, digest({ includeReplyEmail: true }));
		const explicit = await create(who.ana, digest({ notify: "every_run", includeReplyEmail: true }));
		const failuresOnly = await create(who.ana, digest({ notify: "failures_only", includeReplyEmail: true }));
		const off = await create(who.ana, digest({ notify: "off", includeReplyEmail: true }));
		assert.isTrue(included.includeReplyEmail);
		assert.isTrue(explicit.includeReplyEmail);
		assert.isFalse(failuresOnly.includeReplyEmail);
		assert.isFalse(off.includeReplyEmail);
		const rows = await database(
			(sql) =>
				sql<{
					id: string;
					include_reply_email: boolean;
				}>`select id, include_reply_email from schedules where id in (${included.id}, ${explicit.id}, ${failuresOnly.id}, ${off.id})`,
		);
		const byId = new Map(rows.map((row) => [row.id, row.include_reply_email]));
		assert.deepStrictEqual(
			[included.id, explicit.id, failuresOnly.id, off.id].map((id) => byId.get(id)),
			[true, true, false, false],
		);
	});

	it("uses the zone the model gave, and the app's for a person with none saved", async () => {
		assert.strictEqual((await create(who.ana, digest({ timezone: "Europe/London" }))).timezone, "Europe/London");
		assert.strictEqual((await create(who.bob, digest())).timezone, "Asia/Kolkata");
		assert.deepStrictEqual(
			await runPromise(Steps.schedulePreview(who.bob, { rule: { freq: "hourly", minute: 0 } })).then((preview) => [preview.timezone, preview.timezoneSource]),
			["Asia/Kolkata", "fallback"],
		);
		assert.deepStrictEqual(
			await runPromise(Steps.schedulePreview(who.ana, { rule: { freq: "hourly", minute: 0 } })).then((preview) => [preview.timezone, preview.timezoneSource]),
			["Asia/Kolkata", "saved"],
		);
	});

	it("lists only the person's own schedules, with their cadence and state", async () => {
		const mine = await create(who.cy, digest({ title: "Cy's digest", web: "search" }));
		const listed = await runPromise(Steps.listSchedulesForChat(who.cy));
		assert.deepStrictEqual(
			listed.schedules.map((schedule) => schedule.id),
			[mine.id],
		);
		assert.deepInclude(listed.schedules[0]!, {
			title: "Cy's digest",
			cadence: "Every Monday at 7:00 PM",
			timezone: "Asia/Kolkata",
			enabled: true,
			pausedReason: null,
			latestRunStatus: null,
		});
		assert.isString(listed.schedules[0]!.nextRunAt);
		assert.include(listed.manage, "Settings → Schedules");

		const anas = await runPromise(Steps.listSchedulesForChat(who.ana));
		assert.notInclude(
			anas.schedules.map((schedule) => schedule.id),
			mine.id,
		);
		assert.strictEqual(anas.timezone, "Asia/Kolkata");
	});

	it("refuses a time that has passed, and a workspace the person can't ask in", async () => {
		assert.strictEqual(await refusal(who.ana, digest({ rule: { freq: "once", runAt: "2020-01-01T09:00" } })), "That time has passed. Pick a time in the future.");
		const Workspaces = await import("../workspaces/Workspaces.ts");
		const workspace = await runPromise(
			Workspaces.Workspaces.use((workspaces) =>
				workspaces.create({ id: who.ana, email: `${who.ana}@example.invalid` }, { name: `Notes ${tag}`, description: "", instructions: "", icon: null }),
			),
		);
		assert.strictEqual(await refusal(who.bob, digest({ workspaceId: workspace.id })), "This workspace was not found.");
		assert.strictEqual((await create(who.ana, digest({ workspaceId: workspace.id }))).title, "Weekly AI digest");
	});
});
