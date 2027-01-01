/**
 * Whether Schedules are on is a setting and two Tools' policies, in two tables, with the
 * admin's change in a third. On a real Postgres (TEST_DATABASE_URL): a change that fails
 * half-way leaves all of them as they were, and two servers that change them at once end
 * up with the same answer in each. In a schema of its own, which the last test drops.
 */
import { afterAll, assert, beforeAll, beforeEach, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { z } from "zod";
import * as Auth from "../auth/Auth.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Models from "../models/Models.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import * as Database from "../runtime/Database.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import { expected } from "../test-json.ts";
import * as ToolPolicy from "../tools/ToolPolicy.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";

const base = process.env.TEST_DATABASE_URL;
const schema = `test_schedule_switches_${Math.random().toString(36).slice(2, 10)}`;
const url = base && `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;
const admin: AdminActions.Actor = { id: "admin-1", email: "admin@example.invalid" };
const SCHEDULE_TOOLS = ["create_schedule", "list_schedules"];

/** A service that these actions do not use. */
const unused = <I, S>(tag: Context.Key<I, S>) => Layer.succeed(tag, expected<S>({}));

const toolOf = (name: string): ToolRegistry.ServerTool => ({
	name,
	admin: { label: name, summary: "For the test.", category: "automation", defaultEnabled: true },
	description: "Does nothing.",
	inputSchema: z.object({}),
	mode: "step",
	approval: "none",
	execute: () => Effect.succeed({}),
});

/** One server: its own connections and its own kept settings and policies, on the shared database. */
function server() {
	const others = Layer.mergeAll(
		unused(Auth.Auth),
		unused(Accounts.Accounts),
		unused(Invites.Invites),
		unused(Credits.Credits),
		unused(ExtraCredits.ExtraCredits),
		unused(Branding.Branding),
		unused(SignInProviders.SignInProviders),
		unused(OpenRouterKey.OpenRouterKey),
		unused(Models.Models),
		unused(EmailSettings.EmailSettings),
		unused(Mailer.Mailer),
		unused(AdminReports.AdminReports),
		unused(Skills.Skills),
		RateLimits.layer,
	);
	const registered = Layer.effectDiscard(ToolRegistry.ToolRegistry.use((registry) => Effect.forEach(SCHEDULE_TOOLS.map(toolOf), registry.register)).pipe(Effect.orDie));
	const logs: string[] = [];
	const logger = Logger.make(({ message }) => void logs.push(String(message)));
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(registered, AdminActions.layer).pipe(
			Layer.provideMerge(ToolRegistry.live),
			Layer.provideMerge(Layer.mergeAll(others, Settings.layer, ToolPolicy.postgres, AdminEvents.layer)),
			Layer.provideMerge(Database.layer),
			Layer.provideMerge(PonderConfig.layerFromEnv(url ? { DATABASE_URL: url } : {})),
			Layer.provideMerge(Logger.layer([logger])),
		),
	);
	const actions = <A, E>(use: (actions: AdminActions.AdminActions["Service"]) => Effect.Effect<A, E>) => runtime.runPromise(AdminActions.AdminActions.use(use));
	const sql = (statement: string) => runtime.runPromise(PgClient.PgClient.use((client) => client.unsafe(statement)));
	/** What this server acts on: its kept settings and policies, as every reply reads them. */
	const kept = () =>
		runtime.runPromise(
			Effect.gen(function* () {
				const { schedulesEnabled } = yield* Settings.Settings.use((settings) => settings.get);
				const policies = yield* ToolPolicy.ToolPolicy.use((policy) => policy.evaluate(new Map(SCHEDULE_TOOLS.map((name) => [name, { enabled: true, config: {} }])), {}));
				return { schedulesEnabled, tools: SCHEDULE_TOOLS.map((name) => policies[name]!.enabled) };
			}),
		);
	return { runtime, actions, sql, kept, logs };
}

describe.skipIf(!url)("the switches of Schedules", () => {
	const one = server();
	const two = server();
	const setTool = (on: typeof one, name: string, enabled: boolean) => on.actions((actions) => actions.setTool(admin, name, { enabled }));
	const setSchedules = (enabled: boolean) => one.actions((actions) => actions.setSchedulesEnabled(admin, enabled));

	/** What the database has, past what the servers keep. */
	const saved = async () => {
		const [settings] = (await one.sql("select schedules_enabled from settings")) as { schedules_enabled: boolean }[];
		const tools = (await one.sql("select enabled from tool_policies order by tool_name")) as { enabled: boolean }[];
		const events = (await one.sql("select action from admin_events order by id")) as { action: string }[];
		return { schedulesEnabled: settings!.schedules_enabled, tools: tools.map(({ enabled }) => enabled), events: events.map(({ action }) => action) };
	};
	/** Runs `body` before each write of the table, until the next test. */
	const before = async (table: string, body: string) => {
		await one.sql(`create or replace function meddle() returns trigger language plpgsql as $$ begin ${body} return new; end $$`);
		await one.sql(`create trigger meddle before insert or update on ${table} for each row execute function meddle()`);
	};

	beforeAll(async () => {
		await one.sql(`create schema ${schema}`);
		for (const migrate of [
			Settings.Settings.use((settings) => settings.migrate),
			ToolPolicy.ToolPolicy.use((policy) => policy.migrate),
			AdminEvents.AdminEvents.use((events) => events.migrate),
		])
			await one.runtime.runPromise(migrate);
	});

	beforeEach(async () => {
		for (const table of ["settings", "tool_policies", "admin_events"]) await one.sql(`drop trigger if exists meddle on ${table}`);
		await setSchedules(true);
		await one.sql("delete from admin_events");
	});

	afterAll(async () => {
		await one.sql(`drop schema ${schema} cascade`);
		await Promise.all([one.runtime.dispose(), two.runtime.dispose()]);
	});

	it("change together, from either page, with the admin's change in the log", async () => {
		await setSchedules(false);
		assert.deepStrictEqual(await saved(), { schedulesEnabled: false, tools: [false, false], events: ["set-schedules"] });
		assert.deepStrictEqual(await one.kept(), { schedulesEnabled: false, tools: [false, false] });
		await setTool(one, "create_schedule", true);
		assert.deepStrictEqual(await saved(), { schedulesEnabled: true, tools: [true, false], events: ["set-schedules", "set-tool", "set-schedules"] });
		assert.deepStrictEqual(await one.kept(), { schedulesEnabled: true, tools: [true, false] });
	});

	const fails = "raise exception 'the disk is full';";
	const halfWay: Record<string, [table: string, body: string]> = {
		"the second Tool": ["tool_policies", `if new.tool_name = 'create_schedule' then ${fails} end if;`],
		"the setting": ["settings", fails],
	};
	for (const [what, [table, body]] of Object.entries(halfWay)) {
		it(`all stay as they were when the write of ${what} fails`, async () => {
			await before(table, body);
			const failed = await setSchedules(false).then(
				() => false,
				() => true,
			);
			assert.isTrue(failed);
			assert.deepStrictEqual(await saved(), { schedulesEnabled: true, tools: [true, true], events: [] });
			assert.deepStrictEqual(await one.kept(), { schedulesEnabled: true, tools: [true, true] });
		});
	}

	it("a Tool stays on when turning off Schedules with it fails", async () => {
		await setTool(one, "list_schedules", false);
		await before("settings", fails);
		const failed = await setTool(one, "create_schedule", false).then(
			() => false,
			() => true,
		);
		assert.isTrue(failed);
		assert.deepStrictEqual(await saved(), { schedulesEnabled: true, tools: [true, false], events: ["set-tool"] });
		assert.deepStrictEqual(await one.kept(), { schedulesEnabled: true, tools: [true, false] });
	});

	it("change together also when the log can't be written, which the server's own log says", async () => {
		await before("admin_events", fails);
		await setTool(one, "list_schedules", false);
		await setTool(one, "create_schedule", false);
		assert.deepStrictEqual(await saved(), { schedulesEnabled: false, tools: [false, false], events: [] });
		assert.deepStrictEqual(await one.kept(), { schedulesEnabled: false, tools: [false, false] });
		assert.isTrue(one.logs.some((line) => line.includes("could not record set-schedules") && line.includes("the disk is full")));
	});

	it("go off when two servers each turn off one of the Tools at the same time", async () => {
		// Slow commits: without the lock, each server would read the other's Tool before that change is saved.
		await one.sql("create or replace function meddle() returns trigger language plpgsql as $$ begin perform pg_sleep(0.3); return null; end $$");
		await one.sql("create constraint trigger meddle after insert or update on tool_policies deferrable initially deferred for each row execute function meddle()");
		await two.kept();
		await Promise.all([setTool(one, "create_schedule", false), setTool(two, "list_schedules", false)]);
		const { schedulesEnabled, tools } = await saved();
		assert.deepStrictEqual({ schedulesEnabled, tools }, { schedulesEnabled: false, tools: [false, false] });
	});
});
