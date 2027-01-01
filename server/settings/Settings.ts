import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as PonderConfig from "../config.ts";
import { decodeRows } from "../runtime/Database.ts";
import { DEFAULT_DOCUMENT_MB, DEFAULT_FILE_MB } from "../../shared/file-size.ts";

/**
 * App-wide settings that admins change on /admin: one row in `settings`. On the first
 * start it is filled from CHAT_DAILY_CREDITS and CHAT_CREDITS_PER_USD, so a deploy keeps
 * the limits it had. After that the table wins and the two variables are not read.
 *
 * Every reply reads the settings (credits.ts), so they are kept for a few seconds.
 * A change from /admin shows at once in this process.
 */
export type AppSettings = {
	/** Credits a day for each person without their own limit. */
	defaultDailyCredits: number;
	/** Credits per US dollar of OpenRouter cost. With 1000, one credit is $0.001. */
	creditsPerUsd: number;
	/** Credits a day for everyone together; null for no limit. Reached, no reply runs until midnight UTC (credits/Credits.ts). */
	orgDailyCredits: number | null;
	/**
	 * A model that can't read PDFs gets the text this server read from them (file-context.ts).
	 * Off: every PDF goes to the model, and OpenRouter parses it for those that can't.
	 */
	pdfTextOnServer: boolean;
	/** The model that writes the summary when a chat gets too long (compaction/summarize.ts). */
	compactionModel: string;
	/** The model that names a new chat (thread-title.ts). */
	titleModel: string;
	/** With suggestionsUseChatModel on, the model that suggests what to ask next for a reply that does not name its own (reply-suggestions.ts). */
	suggestionsModel: string;
	/** On: the reply's own model suggests what to ask next. Off: DEFAULT_SUGGESTIONS_MODEL does. */
	suggestionsUseChatModel: boolean;
	/** How much Auto may spend on a request (models/AutoRouter.ts). */
	autoCostTier: AutoCostTier;
	/** Off: no one can make a Schedule or run one now, and the sweep starts none (schedules/). Schedules already made stay. */
	schedulesEnabled: boolean;
	/** The most Schedules one person may have, paused ones too (Schedules.create). */
	maxSchedulesPerUser: number;
	/** The app's IANA time zone, for everyone: the day a reply calls today, and a new Schedule's zone when the person has none saved. */
	timezone: string;
	/** The largest file people can upload, in MB (shared/file-size.ts). */
	maxFileMb: number;
	/** The largest document a workspace takes, in MB (shared/file-size.ts). */
	maxDocumentMb: number;
};

export const AUTO_COST_TIERS = ["low", "medium", "high"] as const;
export type AutoCostTier = (typeof AUTO_COST_TIERS)[number];

/** Cheap, with a 1M-token window on every private (ZDR) endpoint. */
export const DEFAULT_COMPACTION_MODEL = "deepseek/deepseek-v4.1-flash";

/** Fast and cheap, with no thinking asked for; on a private (ZDR) endpoint, and on the list an admin picks from (models/Models.ts). */
export const DEFAULT_TITLE_MODEL = "z-ai/glm-5.3";
export const DEFAULT_SUGGESTIONS_MODEL = "deepseek/deepseek-v4.1-flash";

/** The most Schedules a person may have, until an admin changes it, and the range an admin may set. */
export const DEFAULT_MAX_SCHEDULES_PER_USER = 10;
export const MAX_SCHEDULES_RANGE = { min: 1, max: 100 } as const;

/** The people who use the app are in India, until an admin changes it. */
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export type CreditSettings = Pick<AppSettings, "defaultDailyCredits" | "creditsPerUsd">;

const CACHE_MS = 5_000;

const SettingsRow = Schema.Struct({
	default_daily_credits: Schema.Number,
	credits_per_usd: Schema.Number,
	org_daily_credits: Schema.NullOr(Schema.Number),
	pdf_text_on_server: Schema.Boolean,
	compaction_model: Schema.NullOr(Schema.String),
	title_model: Schema.NullOr(Schema.String),
	suggestions_model: Schema.NullOr(Schema.String),
	suggestions_use_chat_model: Schema.Boolean,
	auto_cost_tier: Schema.Literals(AUTO_COST_TIERS),
	schedules_enabled: Schema.Boolean,
	max_schedules_per_user: Schema.Number,
	timezone: Schema.String,
	max_file_mb: Schema.Number,
	max_document_mb: Schema.Number,
});

const LockedRow = SettingsRow.mapFields(Struct.pick(["schedules_enabled"]));

export class Settings extends Context.Service<
	Settings,
	{
		/** Creates and updates the table, and fills it on the first start. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** The settings, kept for 5 seconds. */
		readonly get: Effect.Effect<AppSettings, SqlError>;
		readonly update: (settings: CreditSettings, by: string) => Effect.Effect<void, SqlError>;
		readonly setOrgDailyCredits: (credits: number | null, by: string) => Effect.Effect<void, SqlError>;
		readonly setPdfTextOnServer: (on: boolean, by: string) => Effect.Effect<void, SqlError>;
		readonly setCompactionModel: (model: string, by: string) => Effect.Effect<void, SqlError>;
		readonly setTitleModel: (model: string, by: string) => Effect.Effect<void, SqlError>;
		readonly setSuggestionsModel: (model: string, by: string) => Effect.Effect<void, SqlError>;
		readonly setSuggestionsUseChatModel: (on: boolean, by: string) => Effect.Effect<void, SqlError>;
		readonly setAutoCostTier: (tier: AutoCostTier, by: string) => Effect.Effect<void, SqlError>;
		readonly setSchedulesEnabled: (on: boolean, by: string) => Effect.Effect<void, SqlError>;
		/**
		 * Runs `change` in one transaction that holds the settings row, so such changes run one
		 * at a time, also from other servers: all of what it writes is saved, or none of it.
		 * `change` gets whether Schedules are on now. It must not call `get`, which keeps what it reads.
		 */
		readonly withSchedulesLocked: <A, E, R>(change: (schedulesEnabled: boolean) => Effect.Effect<A, E, R>) => Effect.Effect<A, E | SqlError, R>;
		/** Within MAX_SCHEDULES_RANGE: the route checks it. Schedules a person has above it stay. */
		readonly setMaxSchedulesPerUser: (max: number, by: string) => Effect.Effect<void, SqlError>;
		/** A zone this runtime knows: the route checks it. */
		readonly setTimezone: (timezone: string, by: string) => Effect.Effect<void, SqlError>;
		readonly setMaxFileMb: (mb: number, by: string) => Effect.Effect<void, SqlError>;
		readonly setMaxDocumentMb: (mb: number, by: string) => Effect.Effect<void, SqlError>;
	}
>()("ponder/settings/Settings") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const config = yield* PonderConfig.PonderConfig;
	const cached = yield* Ref.make(Option.none<{ settings: AppSettings; at: number }>());
	const saves = yield* Ref.make(0);

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists settings (
				id integer primary key default 1 check (id = 1),
				default_daily_credits integer not null,
				credits_per_usd integer not null,
				updated_by text,
				updated_at timestamptz not null default now()
			)`;
		// CHAT_DAILY_CREDITS and CHAT_CREDITS_PER_USD, for the first start only (config.ts parses them).
		yield* sql`
			insert into settings (id, default_daily_credits, credits_per_usd)
			values (1, ${config.dailyCredits}, ${config.creditsPerUsd})
			on conflict (id) do nothing`;
		yield* sql`alter table settings add column if not exists pdf_text_on_server boolean not null default true`;
		yield* sql`alter table settings add column if not exists compaction_model text`;
		yield* sql`alter table settings add column if not exists title_model text`;
		yield* sql`alter table settings add column if not exists suggestions_model text`;
		yield* sql`alter table settings add column if not exists suggestions_use_chat_model boolean not null default false`;
		yield* sql`alter table settings add column if not exists auto_cost_tier text not null default 'medium'`;
		yield* sql`alter table settings add column if not exists schedules_enabled boolean not null default true`;
		yield* sql`alter table settings add column if not exists org_daily_credits integer`;
		yield* sql`alter table settings add column if not exists max_schedules_per_user integer not null default ${sql.literal(String(DEFAULT_MAX_SCHEDULES_PER_USER))}`;
		yield* sql`alter table settings add column if not exists timezone text not null default ${sql.literal(`'${DEFAULT_TIMEZONE}'`)}`;
		yield* sql`alter table settings add column if not exists max_file_mb integer not null default ${sql.literal(String(DEFAULT_FILE_MB))}`;
		yield* sql`alter table settings add column if not exists max_document_mb integer not null default ${sql.literal(String(DEFAULT_DOCUMENT_MB))}`;
	});

	const findSettings = SqlSchema.findOneOption({
		Request: Schema.Void,
		Result: SettingsRow,
		execute:
			() => sql`select default_daily_credits, credits_per_usd, org_daily_credits, pdf_text_on_server, compaction_model, title_model, suggestions_model, suggestions_use_chat_model, auto_cost_tier,
			schedules_enabled, max_schedules_per_user, timezone, max_file_mb, max_document_mb from settings where id = 1`,
	});

	// No span of its own: every reply reads the settings, nearly always from the cache.
	const get = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		const known = yield* Ref.get(cached);
		if (Option.isSome(known) && now - known.value.at < CACHE_MS) return known.value.settings;
		const savesBefore = yield* Ref.get(saves);
		// The row is made by migrate, before the server answers. Without it, or with a value
		// that does not decode, the database is not Ponder's: a defect.
		const row = yield* findSettings(undefined).pipe(Effect.flatMap(Effect.fromOption), Effect.catchTags({ SchemaError: Effect.die, NoSuchElementError: Effect.die }));
		const settings: AppSettings = {
			defaultDailyCredits: row.default_daily_credits,
			creditsPerUsd: row.credits_per_usd,
			orgDailyCredits: row.org_daily_credits,
			pdfTextOnServer: row.pdf_text_on_server,
			compactionModel: row.compaction_model ?? DEFAULT_COMPACTION_MODEL,
			titleModel: row.title_model ?? DEFAULT_TITLE_MODEL,
			suggestionsModel: row.suggestions_model ?? DEFAULT_SUGGESTIONS_MODEL,
			suggestionsUseChatModel: row.suggestions_use_chat_model,
			autoCostTier: row.auto_cost_tier,
			schedulesEnabled: row.schedules_enabled,
			maxSchedulesPerUser: row.max_schedules_per_user,
			timezone: row.timezone,
			maxFileMb: row.max_file_mb,
			maxDocumentMb: row.max_document_mb,
		};
		// A save made while this read ran may be newer than the row read, so it is not kept.
		if ((yield* Ref.get(saves)) === savesBefore) yield* Ref.set(cached, Option.some({ settings, at: yield* Clock.currentTimeMillis }));
		return settings;
	});

	// Once a transaction around the save commits: until then a read finds the old row, and may keep it.
	const forget = sql.afterCommit(
		Effect.andThen(
			Ref.update(saves, (count) => count + 1),
			Ref.set(cached, Option.none()),
		),
	);

	const update = Effect.fn("Settings.update")(function* (settings: CreditSettings, by: string) {
		yield* sql`
			update settings set default_daily_credits = ${settings.defaultDailyCredits}, credits_per_usd = ${settings.creditsPerUsd},
				updated_by = ${by}, updated_at = now()
			where id = 1`;
		yield* forget;
	});

	const setOrgDailyCredits = Effect.fn("Settings.setOrgDailyCredits")(function* (credits: number | null, by: string) {
		yield* sql`update settings set org_daily_credits = ${credits}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setPdfTextOnServer = Effect.fn("Settings.setPdfTextOnServer")(function* (on: boolean, by: string) {
		yield* sql`update settings set pdf_text_on_server = ${on}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setCompactionModel = Effect.fn("Settings.setCompactionModel")(function* (model: string, by: string) {
		yield* sql`update settings set compaction_model = ${model}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setTitleModel = Effect.fn("Settings.setTitleModel")(function* (model: string, by: string) {
		yield* sql`update settings set title_model = ${model}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setSuggestionsModel = Effect.fn("Settings.setSuggestionsModel")(function* (model: string, by: string) {
		yield* sql`update settings set suggestions_model = ${model}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setSuggestionsUseChatModel = Effect.fn("Settings.setSuggestionsUseChatModel")(function* (on: boolean, by: string) {
		yield* sql`update settings set suggestions_use_chat_model = ${on}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setAutoCostTier = Effect.fn("Settings.setAutoCostTier")(function* (tier: AutoCostTier, by: string) {
		yield* sql`update settings set auto_cost_tier = ${tier}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setSchedulesEnabled = Effect.fn("Settings.setSchedulesEnabled")(function* (on: boolean, by: string) {
		yield* sql`update settings set schedules_enabled = ${on}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const withSchedulesLocked: Settings["Service"]["withSchedulesLocked"] = (change) =>
		sql.withTransaction(
			Effect.gen(function* () {
				const [row] = yield* sql`select schedules_enabled from settings where id = 1 for update`.pipe(decodeRows(LockedRow));
				return yield* change(row!.schedules_enabled);
			}),
		);

	const setMaxSchedulesPerUser = Effect.fn("Settings.setMaxSchedulesPerUser")(function* (max: number, by: string) {
		yield* sql`update settings set max_schedules_per_user = ${max}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setTimezone = Effect.fn("Settings.setTimezone")(function* (timezone: string, by: string) {
		yield* sql`update settings set timezone = ${timezone}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setMaxFileMb = Effect.fn("Settings.setMaxFileMb")(function* (mb: number, by: string) {
		yield* sql`update settings set max_file_mb = ${mb}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	const setMaxDocumentMb = Effect.fn("Settings.setMaxDocumentMb")(function* (mb: number, by: string) {
		yield* sql`update settings set max_document_mb = ${mb}, updated_by = ${by}, updated_at = now() where id = 1`;
		yield* forget;
	});

	return Settings.of({
		migrate,
		get,
		update,
		setOrgDailyCredits,
		setPdfTextOnServer,
		setCompactionModel,
		setTitleModel,
		setSuggestionsModel,
		setSuggestionsUseChatModel,
		setAutoCostTier,
		setSchedulesEnabled,
		withSchedulesLocked,
		setMaxSchedulesPerUser,
		setTimezone,
		setMaxFileMb,
		setMaxDocumentMb,
	});
});

export const layer = Layer.effect(Settings, make);
