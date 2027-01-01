import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";
import type * as Branding from "../branding/Branding.ts";
import type * as Models from "../models/Models.ts";
import type * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import type * as Settings from "../settings/Settings.ts";
import type { InvalidToolPolicy } from "../tools/ToolPolicy.ts";
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";
import type { Actor, NoPrivateEndpoint, NoTool, ToolChange } from "./AdminActions.ts";

/**
 * Internal implementation of atomic org-settings + built-in Tool patching
 * behind the `AdminActions` seam. Pre-validates private ZDR models upfront
 * and holds the `settings` row lock inside one transaction.
 */

export type OrgSettingsPatch = {
	readonly defaultDailyCredits?: number;
	readonly creditsPerUsd?: number;
	readonly orgDailyCredits?: number | null;
	readonly pdfTextOnServer?: boolean;
	readonly compactionModel?: string;
	readonly titleModel?: string;
	readonly suggestionsModel?: string;
	readonly suggestionsUseChatModel?: boolean;
	readonly autoCostTier?: Settings.AutoCostTier;
	readonly schedulesEnabled?: boolean;
	readonly maxSchedulesPerUser?: number;
	readonly timezone?: string;
	readonly maxFileMb?: number;
	readonly maxDocumentMb?: number;
	readonly appName?: string;
	readonly chatTools?: ReadonlyArray<{ readonly name: string } & ToolChange>;
};

export type SettingsPageSnapshot = Settings.AppSettings & {
	admins: { id: string; name: string; email: string }[];
	openRouterKey: OpenRouterKey.KeyStatus;
	models: { id: string; name: string }[];
};

export type OrgSettingsPatchResult = {
	readonly settings: SettingsPageSnapshot;
	readonly appName: string;
	readonly chatTools: AdminToolEntry[];
};

type SettingsMutators = {
	readonly settings: Effect.Effect<SettingsPageSnapshot, SqlError>;
	readonly updateSettings: (actor: Actor, input: Settings.CreditSettings) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setOrgDailyCredits: (actor: Actor, credits: number | null) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setPdfReading: (actor: Actor, onServer: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setCompactionModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
	readonly setTitleModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
	readonly setSuggestionsModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
	readonly setSuggestionsUseChatModel: (actor: Actor, on: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setAutoCostTier: (actor: Actor, tier: Settings.AutoCostTier) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setSchedulesEnabled: (actor: Actor, on: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setMaxSchedulesPerUser: (actor: Actor, max: number) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setTimezone: (actor: Actor, timezone: string) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setMaxFileMb: (actor: Actor, mb: number) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setMaxDocumentMb: (actor: Actor, mb: number) => Effect.Effect<Settings.AppSettings, SqlError>;
	readonly setAppName: (actor: Actor, appName: string) => Effect.Effect<string, SqlError>;
	readonly setTool: (actor: Actor, name: string, change: ToolChange) => Effect.Effect<AdminToolEntry, NoTool | InvalidToolPolicy | SqlError>;
};

type PatchDeps = {
	readonly sql: PgClient.PgClient;
	readonly settings: Settings.Settings["Service"];
	readonly models: Models.Models["Service"];
	readonly branding: Branding.Branding["Service"];
	readonly mutators: SettingsMutators;
	readonly noPrivateEndpoint: () => NoPrivateEndpoint;
};

export function makeOrgSettingsPatch({ sql, settings, models, branding, mutators, noPrivateEndpoint }: PatchDeps) {
	const validateModels = Effect.fnUntraced(function* (patch: OrgSettingsPatch) {
		const requested = [patch.compactionModel, patch.titleModel, patch.suggestionsModel].filter((value): value is string => value !== undefined);
		if (requested.length === 0) return;
		const available = yield* models.privateModels;
		const allowed = new Set(available.map((model) => model.id));
		for (const model of requested) {
			if (!allowed.has(model)) return yield* noPrivateEndpoint();
		}
	});

	const applyCreditFields = Effect.fnUntraced(function* (actor: Actor, patch: OrgSettingsPatch) {
		if (patch.defaultDailyCredits === undefined && patch.creditsPerUsd === undefined) return;
		const rows = yield* sql<{ default_daily_credits: number; credits_per_usd: number }>`
			select default_daily_credits, credits_per_usd from settings where id = 1 for update`;
		const locked = rows.at(0);
		const base = locked !== undefined ? { defaultDailyCredits: locked.default_daily_credits, creditsPerUsd: locked.credits_per_usd } : yield* settings.get;
		yield* mutators.updateSettings(actor, {
			defaultDailyCredits: patch.defaultDailyCredits ?? base.defaultDailyCredits,
			creditsPerUsd: patch.creditsPerUsd ?? base.creditsPerUsd,
		});
	});

	const applyModelAndCreditFields = Effect.fnUntraced(function* (actor: Actor, patch: OrgSettingsPatch) {
		yield* applyCreditFields(actor, patch);
		if (patch.orgDailyCredits !== undefined) yield* mutators.setOrgDailyCredits(actor, patch.orgDailyCredits);
		if (patch.pdfTextOnServer !== undefined) yield* mutators.setPdfReading(actor, patch.pdfTextOnServer);
		if (patch.compactionModel !== undefined) yield* mutators.setCompactionModel(actor, patch.compactionModel);
		if (patch.titleModel !== undefined) yield* mutators.setTitleModel(actor, patch.titleModel);
		if (patch.suggestionsModel !== undefined) yield* mutators.setSuggestionsModel(actor, patch.suggestionsModel);
		if (patch.suggestionsUseChatModel !== undefined) yield* mutators.setSuggestionsUseChatModel(actor, patch.suggestionsUseChatModel);
		if (patch.autoCostTier !== undefined) yield* mutators.setAutoCostTier(actor, patch.autoCostTier);
	});

	const applyLimitAndScheduleFields = Effect.fnUntraced(function* (actor: Actor, patch: OrgSettingsPatch) {
		if (patch.schedulesEnabled !== undefined) yield* mutators.setSchedulesEnabled(actor, patch.schedulesEnabled);
		if (patch.maxSchedulesPerUser !== undefined) yield* mutators.setMaxSchedulesPerUser(actor, patch.maxSchedulesPerUser);
		if (patch.timezone !== undefined) yield* mutators.setTimezone(actor, patch.timezone);
		if (patch.maxFileMb !== undefined) yield* mutators.setMaxFileMb(actor, patch.maxFileMb);
		if (patch.maxDocumentMb !== undefined) yield* mutators.setMaxDocumentMb(actor, patch.maxDocumentMb);
		if (patch.appName !== undefined) yield* mutators.setAppName(actor, patch.appName);
	});

	return Effect.fn("AdminActions.patchOrgSettings")(function* (
		actor: Actor,
		patch: OrgSettingsPatch,
	): Effect.fn.Return<OrgSettingsPatchResult, NoPrivateEndpoint | NoTool | InvalidToolPolicy | SqlError> {
		yield* validateModels(patch);
		const updatedChatTools: AdminToolEntry[] = [];
		yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* applyModelAndCreditFields(actor, patch);
				yield* applyLimitAndScheduleFields(actor, patch);
				for (const tool of patch.chatTools ?? []) {
					const updated = yield* mutators.setTool(actor, tool.name, {
						...(tool.enabled !== undefined && { enabled: tool.enabled }),
						...(tool.config !== undefined && { config: tool.config }),
					});
					updatedChatTools.push(updated);
				}
			}),
		);
		const [settingsPage, appName] = yield* Effect.all([mutators.settings, branding.appName], { concurrency: "unbounded" });
		return { settings: settingsPage, appName, chatTools: updatedChatTools };
	});
}
