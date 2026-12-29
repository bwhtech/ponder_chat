/**
 * The app's settings row on a real Postgres (TEST_DATABASE_URL, vitest.config.ts). The
 * row is one for the whole database, so the test keeps the values it found and puts
 * them back at the end.
 */
import { assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import * as Settings from "./Settings.ts";

const url = process.env.TEST_DATABASE_URL;
const layer = Settings.layer.pipe(
	Layer.provideMerge(Database.layer),
	Layer.provide(PonderConfig.layerFromEnv({ ...(url ? { DATABASE_URL: url } : {}), CHAT_DAILY_CREDITS: "250", CHAT_CREDITS_PER_USD: "2000" })),
);

describe.skipIf(!url)("Settings", () => {
	it.layer(layer, { excludeTestServices: true })((it) => {
		let found: Settings.AppSettings | undefined;

		it.effect("migrates twice, and fills the row once", () =>
			Effect.gen(function* () {
				const settings = yield* Settings.Settings;
				const sql = yield* PgClient.PgClient;
				yield* settings.migrate;
				yield* settings.migrate;
				const rows = yield* sql<{ count: number }>`select count(*)::int as count from settings`;
				assert.deepStrictEqual(rows, [{ count: 1 }]);
				found = yield* settings.get;
				assert.include(Settings.AUTO_COST_TIERS, found.autoCostTier);
				assert.isNull(found.orgDailyCredits);
			}),
		);

		it.effect("shows a change at once, and keeps the default compaction model without one", () =>
			Effect.gen(function* () {
				const settings = yield* Settings.Settings;
				const sql = yield* PgClient.PgClient;
				yield* settings.update({ defaultDailyCredits: 321, creditsPerUsd: 1234 }, "test-admin");
				yield* settings.setPdfTextOnServer(false, "test-admin");
				yield* settings.setAutoCostTier("high", "test-admin");
				yield* settings.setSchedulesEnabled(false, "test-admin");
				yield* settings.setMaxSchedulesPerUser(25, "test-admin");
				yield* settings.setTimezone("Europe/London", "test-admin");
				yield* settings.setOrgDailyCredits(40_000, "test-admin");
				yield* sql`update settings set compaction_model = null where id = 1`;
				yield* settings.setCompactionModel("z-ai/glm-5.3", "test-admin");
				yield* settings.setTitleModel("openai/gpt-zdr", "test-admin");
				yield* settings.setSuggestionsModel("z-ai/glm-5.3", "test-admin");
				yield* settings.setSuggestionsUseChatModel(true, "test-admin");
				yield* settings.setChatEmailEnabled(false, "test-admin");
				const { maxFileMb: _, maxDocumentMb: __, ...changed } = yield* settings.get;
				assert.deepStrictEqual(changed, {
					defaultDailyCredits: 321,
					creditsPerUsd: 1234,
					orgDailyCredits: 40_000,
					pdfTextOnServer: false,
					compactionModel: "z-ai/glm-5.3",
					titleModel: "openai/gpt-zdr",
					suggestionsModel: "z-ai/glm-5.3",
					suggestionsUseChatModel: true,
					autoCostTier: "high",
					schedulesEnabled: false,
					maxSchedulesPerUser: 25,
					timezone: "Europe/London",
					chatEmailEnabled: false,
				});
				// A change made elsewhere shows after the cache's 5 seconds; one made here, at once.
				yield* sql`update settings set compaction_model = null where id = 1`;
				assert.strictEqual((yield* settings.get).compactionModel, "z-ai/glm-5.3");
				yield* settings.setPdfTextOnServer(false, "test-admin");
				assert.strictEqual((yield* settings.get).compactionModel, Settings.DEFAULT_COMPACTION_MODEL);
			}),
		);

		it.effect("puts the values back", () =>
			Effect.gen(function* () {
				const settings = yield* Settings.Settings;
				const sql = yield* PgClient.PgClient;
				const before = found!;
				yield* settings.update(before, "test-admin");
				yield* settings.setPdfTextOnServer(before.pdfTextOnServer, "test-admin");
				yield* settings.setAutoCostTier(before.autoCostTier, "test-admin");
				yield* settings.setSchedulesEnabled(before.schedulesEnabled, "test-admin");
				yield* settings.setMaxSchedulesPerUser(before.maxSchedulesPerUser, "test-admin");
				yield* settings.setTimezone(before.timezone, "test-admin");
				yield* settings.setOrgDailyCredits(before.orgDailyCredits, "test-admin");
				yield* sql`update settings set compaction_model = ${before.compactionModel === Settings.DEFAULT_COMPACTION_MODEL ? null : before.compactionModel} where id = 1`;
				yield* sql`update settings set title_model = ${before.titleModel === Settings.DEFAULT_TITLE_MODEL ? null : before.titleModel} where id = 1`;
				yield* sql`update settings set suggestions_model = ${before.suggestionsModel === Settings.DEFAULT_SUGGESTIONS_MODEL ? null : before.suggestionsModel} where id = 1`;
				yield* settings.setSuggestionsUseChatModel(before.suggestionsUseChatModel, "test-admin");
				yield* settings.setChatEmailEnabled(before.chatEmailEnabled, "test-admin");
			}),
		);
	});
});
