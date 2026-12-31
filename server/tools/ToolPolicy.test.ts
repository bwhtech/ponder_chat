/**
 * The Tools' policies: which row wins, what can be saved, and how long a read is kept. The
 * rules run on both adapters. The Postgres ones run in a scoped schema of their own
 * (TEST_DATABASE_URL), created before and dropped after the layer.
 */
import { assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { z } from "zod";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import * as ToolPolicy from "./ToolPolicy.ts";

const base = process.env.TEST_DATABASE_URL;
const schema = `test_tool_policy_${Math.random().toString(36).slice(2, 10)}`;
const url = base && `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;

const org = { scopeType: "org", scopeId: "", updatedBy: "admin-1" } as const;
const defaultsOf = (toolName: string, enabled = true, config: ToolPolicy.ToolConfig = {}) => new Map([[toolName, { enabled, config }]]);

/** The policy of one Tool, read as a step reads it unless `fresh` is false. */
const policyOf = (
	toolName: string,
	ctx: ToolPolicy.PolicyEvalContext = {},
	{ enabled = true, config = {}, fresh = true }: { enabled?: boolean; config?: ToolPolicy.ToolConfig; fresh?: boolean } = {},
) => ToolPolicy.ToolPolicy.use((policy) => policy.evaluate(defaultsOf(toolName, enabled, config), ctx, { fresh })).pipe(Effect.map((policies) => policies[toolName]!));

const set = (input: ToolPolicy.SetToolPolicyInput) => ToolPolicy.ToolPolicy.use((policy) => policy.set(input));

/** What both adapters do. Each test has a Tool of its own. */
const rules: Record<string, Effect.Effect<void, unknown, ToolPolicy.ToolPolicy>> = {
	"has the Tool's defaults without a row": Effect.gen(function* () {
		const policy = yield* policyOf("no_row", { workspaceId: "w1", roles: ["editor"] }, { enabled: false, config: { depth: 2 } });
		assert.deepStrictEqual(policy, { toolName: "no_row", enabled: false, config: { depth: 2 }, source: "default", updatedBy: null, updatedAt: null });
	}),

	"takes the most specific row: workspace, then role, then organisation": Effect.gen(function* () {
		const toolName = "scoped_tool";
		yield* set({ ...org, toolName, enabled: false });
		yield* set({ ...org, toolName, scopeType: "role", scopeId: "editor", enabled: true });
		yield* set({ ...org, toolName, scopeType: "workspace", scopeId: "w1", enabled: false });
		const decided = (ctx: ToolPolicy.PolicyEvalContext) => Effect.map(policyOf(toolName, ctx), ({ enabled, source }) => [source, enabled]);
		assert.deepStrictEqual(yield* decided({}), ["org", false]);
		assert.deepStrictEqual(yield* decided({ roles: ["editor"] }), ["role", true]);
		assert.deepStrictEqual(yield* decided({ roles: ["editor"], workspaceId: "w1" }), ["workspace", false]);
		// Another role's or Workspace's row says nothing about this one.
		assert.deepStrictEqual(yield* decided({ roles: ["viewer"], workspaceId: "w2" }), ["org", false]);
	}),

	"keeps the organisation's config under a more specific row": Effect.gen(function* () {
		const toolName = "layered_tool";
		yield* set({ ...org, toolName, enabled: true, config: { scope: "team", limit: 5 } });
		yield* set({ ...org, toolName, scopeType: "workspace", scopeId: "w1", enabled: true, config: { limit: 1 } });
		const { config } = yield* policyOf(toolName, { workspaceId: "w1" }, { config: { scope: "self", limit: 9, signed: true } });
		assert.deepStrictEqual(config, { scope: "team", limit: 1, signed: true });
	}),

	"keeps the config when only the switch changes": Effect.gen(function* () {
		const toolName = "switched_tool";
		yield* set({ ...org, toolName, enabled: true, config: { limit: 5 } });
		const row = yield* set({ ...org, toolName, enabled: false, updatedBy: "admin-2" });
		assert.deepInclude(row, { enabled: false, config: { limit: 5 }, updatedBy: "admin-2" });
	}),

	"refuses a scope without its id, and an organisation's with one": Effect.gen(function* () {
		const toolName = "badly_scoped";
		for (const scope of [
			{ scopeType: "org", scopeId: "w1" },
			{ scopeType: "role", scopeId: "" },
			{ scopeType: "workspace", scopeId: "" },
		] as const) {
			const error = yield* Effect.flip(set({ ...org, ...scope, toolName, enabled: false }));
			assert.instanceOf(error, ToolPolicy.InvalidToolPolicy);
			assert.strictEqual(error.reason, "scope");
		}
		assert.strictEqual((yield* policyOf(toolName, { workspaceId: "w1" })).source, "default");
	}),

	"refuses a name that no Tool can have": Effect.gen(function* () {
		const error = yield* Effect.flip(set({ ...org, toolName: "slack__post", enabled: true }));
		assert.instanceOf(error, ToolPolicy.InvalidToolPolicy);
		assert.strictEqual(error.reason, "name");
	}),

	"checks the config with the Tool's schema, and saves what the schema gives": Effect.gen(function* () {
		const toolName = "checked_tool";
		const configSchema = z.object({ limit: z.number().max(10), scope: z.string().default("self") });
		const error = yield* Effect.flip(set({ ...org, toolName, enabled: true, config: { limit: 11 }, configSchema }));
		assert.instanceOf(error, ToolPolicy.InvalidToolPolicy);
		assert.strictEqual(error.reason, "config");
		assert.match(error.issues[0]!, /^limit: /);
		assert.strictEqual((yield* policyOf(toolName)).source, "default");
		yield* set({ ...org, toolName, enabled: true, config: { limit: 3, unknown: 1 }, configSchema });
		assert.deepStrictEqual((yield* policyOf(toolName)).config, { limit: 3, scope: "self" });
	}),

	"shows a change at once, though the rows are kept": Effect.gen(function* () {
		const toolName = "kept_tool";
		assert.isTrue((yield* policyOf(toolName, {}, { fresh: false })).enabled);
		yield* set({ ...org, toolName, enabled: false });
		assert.isFalse((yield* policyOf(toolName, {}, { fresh: false })).enabled);
	}),

	"lists the rows of one scope by name": Effect.gen(function* () {
		const scope = { scopeType: "workspace", scopeId: "listed" } as const;
		for (const toolName of ["tool_b", "tool_a"]) yield* set({ ...org, ...scope, toolName, enabled: false });
		const rows = yield* ToolPolicy.ToolPolicy.use((policy) => policy.list(scope));
		assert.deepStrictEqual(
			rows.map((row) => row.toolName),
			["tool_a", "tool_b"],
		);
	}),
};

describe("ToolPolicy in memory", () => {
	for (const [name, rule] of Object.entries(rules)) it.effect(name, () => rule.pipe(Effect.provide(ToolPolicy.memory())));

	it.effect("starts from its seed", () =>
		Effect.gen(function* () {
			assert.isFalse((yield* policyOf("seeded_tool")).enabled);
		}).pipe(Effect.provide(ToolPolicy.memory([{ toolName: "seeded_tool", enabled: false }]))),
	);
});

const testSchema = Layer.effectDiscard(
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		yield* Effect.acquireRelease(sql.unsafe(`create schema if not exists ${schema}`), () => sql.unsafe(`drop schema if exists ${schema} cascade`).pipe(Effect.ignore));
	}),
);

const postgres = Layer.mergeAll(ToolPolicy.postgres, testSchema).pipe(
	Layer.provideMerge(Database.layer),
	Layer.provide(PonderConfig.layerFromEnv(url ? { DATABASE_URL: url } : {})),
);

describe.skipIf(!url)("ToolPolicy on Postgres", () => {
	it.layer(postgres)((it) => {
		const migrate = ToolPolicy.ToolPolicy.use((policy) => policy.migrate);
		const resetTables = Effect.gen(function* () {
			const sql = yield* PgClient.PgClient;
			yield* sql`drop table if exists tool_policies, settings`;
		});
		const migrated = Effect.gen(function* () {
			yield* resetTables;
			yield* migrate;
		});
		const schedules = Effect.map(Effect.all([policyOf("list_schedules"), policyOf("create_schedule")]), (policies) => policies.map(({ enabled, source }) => [source, enabled]));

		it.effect("has the defaults before its table is made", () =>
			Effect.gen(function* () {
				yield* resetTables;
				assert.strictEqual((yield* policyOf("any_tool")).source, "default");
				assert.strictEqual((yield* policyOf("any_tool", {}, { fresh: false })).source, "default");
				assert.deepStrictEqual(yield* ToolPolicy.ToolPolicy.use((policy) => policy.list({ scopeType: "org", scopeId: "" })), []);
			}),
		);

		it.effect("migrates twice and under concurrent startup, also without the settings", () =>
			Effect.gen(function* () {
				yield* resetTables;
				yield* Effect.all([migrate, migrate], { concurrency: "unbounded" });
				yield* migrate;
				assert.deepStrictEqual(yield* schedules, [
					["default", true],
					["default", true],
				]);
			}),
		);

		it.effect("copies whether Schedules are on once, and keeps an admin's later choice", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* resetTables;
				yield* sql`create table settings (id integer primary key, schedules_enabled boolean not null)`;
				yield* sql`insert into settings values (1, false)`;
				yield* migrate;
				assert.deepStrictEqual(yield* schedules, [
					["org", false],
					["org", false],
				]);
				yield* set({ ...org, toolName: "list_schedules", enabled: true });
				yield* migrate;
				assert.deepStrictEqual(yield* schedules, [
					["org", true],
					["org", false],
				]);
			}),
		);

		const sendEmail = Effect.map(policyOf("send_email"), ({ enabled, source }) => [source, enabled]);
		const hasChatEmailColumn = Effect.gen(function* () {
			const sql = yield* PgClient.PgClient;
			const found = yield* sql`select 1 from information_schema.columns where table_schema = ${schema} and table_name = 'settings' and column_name = 'chat_email_enabled'`;
			return found.length > 0;
		});
		const oldSettings = (on: boolean) =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* resetTables;
				yield* sql`create table settings (id integer primary key, schedules_enabled boolean not null default true, chat_email_enabled boolean not null default true)`;
				yield* sql`insert into settings (id, chat_email_enabled) values (1, ${on})`;
			});

		it.effect("backfills chat_email_enabled when off, keeps a second run idempotent, and leaves the legacy column intact for rollback", () =>
			Effect.gen(function* () {
				yield* oldSettings(false);
				yield* migrate;
				assert.deepStrictEqual(yield* sendEmail, ["org", false]);
				assert.isTrue(yield* hasChatEmailColumn);
				yield* migrate;
				assert.deepStrictEqual(yield* sendEmail, ["org", false]);
			}),
		);

		it.effect("keeps an existing send_email policy over chat_email_enabled and keeps the legacy column in sync on writes", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const legacyEnabled = Effect.map(sql<{ chat_email_enabled: boolean }>`select chat_email_enabled from settings where id = 1`, ([row]) => row?.chat_email_enabled);
				yield* oldSettings(true);
				yield* migrate;
				yield* set({ ...org, toolName: "send_email", enabled: false, config: { recipientScope: "self" } });
				assert.isFalse(yield* legacyEnabled);
				yield* set({ ...org, toolName: "send_email", enabled: true, config: { recipientScope: "self" } });
				assert.isTrue(yield* legacyEnabled);
				const before = yield* policyOf("send_email");
				yield* sql`update settings set chat_email_enabled = false where id = 1`;
				yield* migrate;
				assert.isTrue(yield* hasChatEmailColumn);
				assert.deepStrictEqual(yield* policyOf("send_email"), before);
			}),
		);

		for (const [name, rule] of Object.entries(rules)) it.effect(name, () => Effect.andThen(migrated, rule));

		it.effect("in a transaction, a change is forgotten with a rollback and shown after a commit", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* migrated;
				const toolName = "in_transaction";
				const kept = Effect.map(policyOf(toolName, {}, { fresh: false }), ({ enabled }) => enabled);
				const turnOff = set({ ...org, toolName, enabled: false });
				yield* Effect.flip(sql.withTransaction(Effect.andThen(turnOff, Effect.fail("undone"))));
				assert.isTrue(yield* kept);
				yield* sql.withTransaction(turnOff);
				assert.isFalse(yield* kept);
			}),
		);

		it.effect("keeps the rows for 5 seconds, and reads them now when fresh", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* migrated;
				const toolName = "changed_elsewhere";
				yield* set({ ...org, toolName, enabled: true });
				const kept = Effect.map(policyOf(toolName, {}, { fresh: false }), ({ enabled }) => enabled);
				assert.isTrue(yield* kept);
				yield* sql`update tool_policies set enabled = false where tool_name = ${toolName}`;
				assert.isTrue(yield* kept);
				assert.isFalse((yield* policyOf(toolName)).enabled);
				yield* TestClock.adjust("5 seconds");
				assert.isFalse(yield* kept);
			}),
		);
	});
});
