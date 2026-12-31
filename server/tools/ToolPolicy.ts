import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type { z } from "zod";
import { decodeRows, pgCode } from "../runtime/Database.ts";

/**
 * Whether each built-in Tool is on, and its settings: the rows of `tool_policies` over the
 * defaults that the Tool registers with (ToolRegistry.ts). A row is for the whole
 * organisation, a role or a Workspace. The most specific row decides whether the Tool is
 * on: workspace > role > org > default. Settings go key by key in the same order, so a
 * Workspace's row that changes one key keeps the organisation's others.
 *
 * Every reply reads the rows, so they are kept for a few seconds, as Settings are. A step
 * that is about to act reads them again (`fresh`).
 */
export type PolicyScopeType = "org" | "role" | "workspace";

export type PolicyScopeKey =
	{ readonly scopeType: "org"; readonly scopeId: "" } | { readonly scopeType: "role"; readonly scopeId: string } | { readonly scopeType: "workspace"; readonly scopeId: string };

/** Who and where a policy is read for. With several roles, the first one that has a row decides. */
export type PolicyEvalContext = {
	readonly workspaceId?: string;
	readonly roles?: readonly string[];
};

export type ToolConfig = Record<string, unknown>;

export type PolicyDefaults = ReadonlyMap<string, { readonly enabled: boolean; readonly config: ToolConfig }>;

export type ResolvedPolicy = {
	readonly toolName: string;
	readonly enabled: boolean;
	readonly config: ToolConfig;
	/** The scope of the row that decided `enabled`. */
	readonly source: PolicyScopeType | "default";
	readonly updatedBy: string | null;
	readonly updatedAt: string | null;
};

/** The policies as plain data, without who changed them. */
export type PolicySnapshot = Record<string, { readonly enabled: boolean; readonly config: ToolConfig }>;

export type ToolPolicyRow = {
	readonly toolName: string;
	readonly scopeType: PolicyScopeType;
	readonly scopeId: string;
	readonly enabled: boolean;
	readonly config: ToolConfig;
	readonly updatedBy: string | null;
	readonly updatedAt: string;
};

export type SetToolPolicyInput = {
	readonly toolName: string;
	readonly scopeType: PolicyScopeType;
	/** Empty for "org"; the role's or the Workspace's id for the others. */
	readonly scopeId: string;
	readonly enabled: boolean;
	/** The row's whole config. Left out, the row keeps the config it has. */
	readonly config?: ToolConfig;
	/** The Tool's own check of `config`. What it gives back is what is saved. */
	readonly configSchema?: z.ZodType<ToolConfig>;
	readonly updatedBy: string;
};

export type PolicySeed = Pick<ToolPolicyRow, "toolName" | "enabled"> & Partial<ToolPolicyRow>;

/** A Tool's name. "__" is left to Connector tools, which are named `<connector>__<tool>`. */
export const isToolName = (name: string) => /^[a-z][a-z0-9_]{1,63}$/.test(name) && !name.includes("__");

/** A policy that can't be saved. `issues` names the config's keys and what is wrong with them. */
export class InvalidToolPolicy extends Schema.TaggedError<InvalidToolPolicy>()("InvalidToolPolicy", {
	reason: Schema.Literals(["name", "scope", "config"]),
	issues: Schema.Array(Schema.String),
}) {
	override get message() {
		if (this.reason === "name") return "That is not a Tool's name.";
		if (this.reason === "scope") return "An organisation's policy has no scope id, and a role's or a Workspace's needs one.";
		return ["These Tool settings are not valid.", ...this.issues].join(" ");
	}
}

export class ToolPolicy extends Context.Service<
	ToolPolicy,
	{
		/** Creates the table, and moves the switches that were settings before into it. An existing row stays. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** The policy of each Tool in `defaults`, or only of `tools`. `fresh` reads the rows now, not the kept ones. */
		readonly evaluate: (
			defaults: PolicyDefaults,
			ctx: PolicyEvalContext,
			options?: {
				readonly tools?: readonly string[];
				readonly fresh?: boolean;
				/** Called only when at least one role-scoped policy row exists. */
				readonly loadRoles?: Effect.Effect<readonly string[], SqlError>;
			},
		) => Effect.Effect<Record<string, ResolvedPolicy>, SqlError>;
		/** The rows of one scope, by Tool name. */
		readonly list: (scope: PolicyScopeKey) => Effect.Effect<readonly ToolPolicyRow[], SqlError>;
		/** In a transaction of the caller's, the row is part of it, and the kept rows are forgotten once it commits. */
		readonly set: (input: SetToolPolicyInput) => Effect.Effect<ToolPolicyRow, InvalidToolPolicy | SqlError>;
	}
>()("ponder/tools/ToolPolicy") {}

const CACHE_MS = 5_000;

type Change = Omit<ToolPolicyRow, "config" | "updatedAt"> & { readonly config: ToolConfig | undefined };

/** Where the rows are. */
type Store = {
	readonly migrate: Effect.Effect<void, SqlError>;
	/** All rows, or those of `tools`. */
	readonly rows: (tools?: readonly string[]) => Effect.Effect<readonly ToolPolicyRow[], SqlError>;
	readonly save: (change: Change) => Effect.Effect<ToolPolicyRow, SqlError>;
	/** Runs `effect` once the open transaction commits, never when it rolls back, or now without one. */
	readonly afterCommit: (effect: Effect.Effect<void>) => Effect.Effect<void>;
};

const makeWith = Effect.fnUntraced(function* (store: Store) {
	const cached = yield* Ref.make(Option.none<{ rows: readonly ToolPolicyRow[]; at: number }>());
	const saves = yield* Ref.make(0);
	const forget = Effect.andThen(
		Ref.update(saves, (count) => count + 1),
		Ref.set(cached, Option.none()),
	);

	const keptRows = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		const known = yield* Ref.get(cached);
		if (Option.isSome(known) && now - known.value.at < CACHE_MS) return known.value.rows;
		const savesBefore = yield* Ref.get(saves);
		const rows = yield* store.rows();
		// A save made while this read ran may be newer than the rows read, so they are not kept.
		if ((yield* Ref.get(saves)) === savesBefore) yield* Ref.set(cached, Option.some({ rows, at: yield* Clock.currentTimeMillis }));
		return rows;
	});

	// No span of its own: every reply reads the policies, nearly always from the cache.
	const evaluate: ToolPolicy["Service"]["evaluate"] = Effect.fnUntraced(function* (defaults, ctx, { tools = [...defaults.keys()], fresh = false, loadRoles } = {}) {
		if (!tools.length) return {};
		const rows = yield* fresh ? store.rows(tools) : keptRows;
		const resolvedCtx = !ctx.roles && loadRoles && rows.some((row) => row.scopeType === "role") ? { ...ctx, roles: yield* loadRoles } : ctx;
		return Object.fromEntries(
			tools.flatMap((toolName) => {
				const byDefault = defaults.get(toolName);
				return byDefault ? [[toolName, resolve(toolName, byDefault, layersFor(toolName, rows, resolvedCtx))]] : [];
			}),
		);
	});

	const list = Effect.fn("ToolPolicy.list")(function* (scope: PolicyScopeKey) {
		const rows = yield* store.rows();
		return rows.filter((row) => row.scopeType === scope.scopeType && row.scopeId === scope.scopeId).sort((a, b) => (a.toolName < b.toolName ? -1 : 1));
	});

	const set = Effect.fn("ToolPolicy.set")(function* ({ configSchema, config, ...input }: SetToolPolicyInput) {
		if (!isToolName(input.toolName)) return yield* new InvalidToolPolicy({ reason: "name", issues: [] });
		if ((input.scopeType === "org") !== (input.scopeId === "")) return yield* new InvalidToolPolicy({ reason: "scope", issues: [] });
		const checked = config && configSchema ? yield* checkConfig(configSchema, config) : config;
		const row = yield* store.save({ ...input, config: checked });
		yield* store.afterCommit(forget);
		return row;
	});

	return ToolPolicy.of({ migrate: Effect.andThen(store.migrate, forget), evaluate, list, set });
});

const checkConfig = Effect.fnUntraced(function* (schema: z.ZodType<ToolConfig>, config: ToolConfig) {
	const result = yield* Effect.promise(() => schema.safeParseAsync(config));
	if (result.success) return result.data;
	return yield* new InvalidToolPolicy({
		reason: "config",
		issues: result.error.issues.map(({ path, message }) => (path.length ? `${path.map(String).join(".")}: ${message}` : message)),
	});
});

/** The Tool's rows that apply, the least specific first. */
function layersFor(toolName: string, rows: readonly ToolPolicyRow[], { workspaceId, roles = [] }: PolicyEvalContext): ToolPolicyRow[] {
	const own = rows.filter((row) => row.toolName === toolName);
	const find = (type: PolicyScopeType, id: string) => own.find((row) => row.scopeType === type && row.scopeId === id);
	const role = roles.map((id) => find("role", id)).find((row) => row !== undefined);
	return [find("org", ""), role, workspaceId ? find("workspace", workspaceId) : undefined].filter((row) => row !== undefined);
}

function resolve(toolName: string, byDefault: { enabled: boolean; config: ToolConfig }, layers: ToolPolicyRow[]): ResolvedPolicy {
	const top = layers.at(-1);
	return {
		toolName,
		enabled: top?.enabled ?? byDefault.enabled,
		config: layers.reduce<ToolConfig>((config, row) => ({ ...config, ...row.config }), byDefault.config),
		source: top?.scopeType ?? "default",
		updatedBy: top?.updatedBy ?? null,
		updatedAt: top?.updatedAt ?? null,
	};
}

const PolicyRow = Schema.Struct({
	tool_name: Schema.String,
	scope_type: Schema.Literals(["org", "role", "workspace"]),
	scope_id: Schema.String,
	enabled: Schema.Boolean,
	config: Schema.Record(Schema.String, Schema.Unknown),
	updated_by: Schema.NullOr(Schema.String),
	updated_at: Schema.Date,
});

const fromRow = (row: typeof PolicyRow.Type): ToolPolicyRow => ({
	toolName: row.tool_name,
	scopeType: row.scope_type,
	scopeId: row.scope_id,
	enabled: row.enabled,
	config: row.config,
	updatedBy: row.updated_by,
	updatedAt: row.updated_at.toISOString(),
});

const makePostgres = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;

	const hasSetting = (column: string) =>
		Effect.map(
			sql`
				select 1 from pg_attribute
				where attrelid = to_regclass('settings') and attname = ${column} and not attisdropped`,
			(found) => found.length > 0,
		);

	const migrate = sql.withTransaction(
		Effect.gen(function* () {
			yield* sql`select pg_advisory_xact_lock(hashtext('ponder.tool_policies.migrate'))`;
			yield* sql`
				create table if not exists tool_policies (
					tool_name text not null,
					scope_type text not null default 'org' check (scope_type in ('org', 'role', 'workspace')),
					scope_id text not null default '',
					enabled boolean not null default true,
					config jsonb not null default '{}'::jsonb,
					updated_by text,
					updated_at timestamptz not null default now(),
					primary key (tool_name, scope_type, scope_id)
				)`;
			// Backfill when a row is missing; ON CONFLICT DO NOTHING keeps any admin choice in tool_policies.
			if (yield* hasSetting("schedules_enabled")) {
				yield* sql`
					insert into tool_policies (tool_name, enabled)
					select name, schedules_enabled from settings, unnest(array['list_schedules', 'create_schedule']) as name
					where settings.id = 1
					on conflict do nothing`;
			}
			// Backfill if an older branch added chat_email_enabled; leave the column intact so rollback never resets it to true.
			if (yield* hasSetting("chat_email_enabled")) {
				yield* sql`
					insert into tool_policies (tool_name, enabled)
					select 'send_email', chat_email_enabled from settings where id = 1
					on conflict do nothing`;
			}
		}),
	);

	const rows = (tools?: readonly string[]) =>
		sql`select tool_name, scope_type, scope_id, enabled, config, updated_by, updated_at from tool_policies
			${tools ? sql`where tool_name in ${sql.in(tools)}` : sql``}`.pipe(
			decodeRows(PolicyRow),
			Effect.map((found) => found.map(fromRow)),
			// Before the migration there are no rows: every Tool has its defaults.
			Effect.catchTags({ SqlError: (error) => (pgCode(error) === "42P01" ? Effect.succeed([]) : Effect.fail(error)) }),
		);

	const save = Effect.fnUntraced(function* ({ toolName, scopeType, scopeId, enabled, config, updatedBy }: Change) {
		return yield* sql.withTransaction(
			Effect.gen(function* () {
				const [row] = yield* sql`
					insert into tool_policies (tool_name, scope_type, scope_id, enabled, config, updated_by)
					values (${toolName}, ${scopeType}, ${scopeId}, ${enabled}, ${sql.json(config ?? {})}, ${updatedBy})
					on conflict (tool_name, scope_type, scope_id) do update set
						enabled = excluded.enabled, ${config ? sql`config = excluded.config,` : sql``}
						updated_by = excluded.updated_by, updated_at = now()
					returning tool_name, scope_type, scope_id, enabled, config, updated_by, updated_at`.pipe(decodeRows(PolicyRow));
				// Keep legacy preview column in sync while present so a rollback never flips send_email back on.
				if (toolName === "send_email" && scopeType === "org" && scopeId === "" && (yield* hasSetting("chat_email_enabled"))) {
					yield* sql`update settings set chat_email_enabled = ${enabled} where id = 1`;
				}
				return fromRow(row!);
			}),
		);
	});

	return yield* makeWith({ migrate, rows, save, afterCommit: sql.afterCommit });
});

const makeMemory = Effect.fnUntraced(function* (seed: readonly PolicySeed[]) {
	const keyOf = (row: Pick<ToolPolicyRow, "toolName" | "scopeType" | "scopeId">) => JSON.stringify([row.toolName, row.scopeType, row.scopeId]);
	const kept = new Map(
		seed
			.map((row): ToolPolicyRow => ({ scopeType: "org", scopeId: "", config: {}, updatedBy: null, updatedAt: new Date(0).toISOString(), ...row }))
			.map((row) => [keyOf(row), row]),
	);
	return yield* makeWith({
		migrate: Effect.void,
		rows: (tools) => Effect.sync(() => [...kept.values()].filter((row) => !tools || tools.includes(row.toolName))),
		save: ({ config, ...change }) =>
			Effect.map(Clock.currentTimeMillis, (now) => {
				const row = { ...change, config: config ?? kept.get(keyOf(change))?.config ?? {}, updatedAt: new Date(now).toISOString() };
				kept.set(keyOf(row), row);
				return row;
			}),
		afterCommit: (effect) => effect,
	});
});

export const postgres = Layer.effect(ToolPolicy, makePostgres);

/** The policies in memory, for tests. */
export const memory = (seed: readonly PolicySeed[] = []) => Layer.effect(ToolPolicy, makeMemory(seed));
