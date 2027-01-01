import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import { z } from "zod";
import { MAX_DOCUMENT_MB, MAX_FILE_MB, MIN_FILE_MB } from "../../shared/file-size.ts";
import { isTimeZone } from "../../shared/schedules.ts";
import * as AdminActions from "../admin/AdminActions.ts";
import { emailStatus, signInSettings } from "../admin/answers.ts";
import * as Branding from "../branding/Branding.ts";
import * as Models from "../models/Models.ts";
import * as Settings from "../settings/Settings.ts";
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";
import { defineMcpTool, type McpCallContext, type McpToolSpec } from "./tool.ts";

const credits = z.number().int().min(0).max(1_000_000);
const SETTINGS_SECTIONS = ["settings", "sign_in", "email", "chat_tools", "models"] as const;
const DEFAULT_SECTIONS: readonly (typeof SETTINGS_SECTIONS)[number][] = ["settings", "sign_in", "email", "chat_tools"];

const chatToolChangeSchema = z
	.strictObject({
		name: z.string().trim().min(1).max(120).describe("Built-in chat tool name from get_org_settings."),
		enabled: z.boolean().optional(),
		config: z.record(z.string(), z.unknown()).optional(),
	})
	.superRefine((value, ctx) => {
		if (value.enabled === undefined && value.config === undefined) {
			ctx.addIssue({ code: "custom", message: "Provide enabled, config, or both for each chat tool." });
		}
	});

const orgSettingsInput = z
	.strictObject({
		defaultDailyCredits: credits.optional(),
		creditsPerUsd: z.number().int().min(1).max(1_000_000_000).optional(),
		orgDailyCredits: credits.nullable().optional(),
		pdfTextOnServer: z.boolean().optional(),
		compactionModel: z.string().min(1).optional(),
		titleModel: z.string().min(1).optional(),
		suggestionsModel: z.string().min(1).optional(),
		suggestionsUseChatModel: z.boolean().optional(),
		autoCostTier: z.enum(Settings.AUTO_COST_TIERS).optional(),
		schedulesEnabled: z.boolean().optional(),
		maxSchedulesPerUser: z.number().int().min(Settings.MAX_SCHEDULES_RANGE.min).max(Settings.MAX_SCHEDULES_RANGE.max).optional(),
		timezone: z.string().max(100).refine(isTimeZone, "Invalid IANA time zone.").optional(),
		maxFileMb: z.number().int().min(MIN_FILE_MB).max(MAX_FILE_MB).optional(),
		maxDocumentMb: z.number().int().min(MIN_FILE_MB).max(MAX_DOCUMENT_MB).optional(),
		appName: z.string().max(Branding.MAX_APP_NAME_LENGTH).optional(),
		chatTools: z.array(chatToolChangeSchema).min(1).max(50).optional(),
	})
	.superRefine((value, ctx) => {
		if (Object.keys(value).length === 0) {
			ctx.addIssue({ code: "custom", message: "Provide at least one setting or chatTools entry to update." });
		}
	});

type OrgSettingsUpdate = z.infer<typeof orgSettingsInput>;

const signInStatusSchema = signInSettings.pick({ email: true, microsoft: true });

function compactChatTool(tool: AdminToolEntry) {
	return {
		name: tool.name,
		label: tool.label,
		category: tool.category,
		enabled: tool.enabled,
		configValid: tool.configValid,
		...(Object.keys(tool.config).length > 0 && { config: tool.config }),
		...(tool.requires.length > 0 && { requires: tool.requires }),
		prerequisite: tool.prerequisite,
	};
}

/** Validates all requested model overrides upfront before writing any setting. */
const validateModelPatch = Effect.fn("McpConfig.validateModelPatch")(function* (input: OrgSettingsUpdate) {
	const requested = [input.compactionModel, input.titleModel, input.suggestionsModel].filter((value): value is string => value !== undefined);
	if (requested.length === 0) return;
	const available = yield* Models.Models.use((models) => models.privateModels);
	const allowedIds = new Set(available.map((model) => model.id));
	for (const model of requested) {
		if (!allowedIds.has(model)) return yield* new AdminActions.NoPrivateEndpoint();
	}
});

const applyCreditUpdate = Effect.fn("McpConfig.applyCreditUpdate")(function* (
	sql: PgClient.PgClient,
	actions: AdminActions.AdminActions["Service"],
	actor: AdminActions.Actor,
	input: OrgSettingsUpdate,
) {
	if (input.defaultDailyCredits === undefined && input.creditsPerUsd === undefined) return;
	// Lock the single settings row inside the transaction so omitted credit fields never overwrite concurrent edits.
	const rows = yield* sql<{ default_daily_credits: number; credits_per_usd: number }>`
		select default_daily_credits, credits_per_usd from settings where id = 1 for update`;
	const locked = rows.at(0);
	const base =
		locked !== undefined ? { defaultDailyCredits: locked.default_daily_credits, creditsPerUsd: locked.credits_per_usd } : yield* Settings.Settings.use((settings) => settings.get);
	yield* actions.updateSettings(actor, {
		defaultDailyCredits: input.defaultDailyCredits ?? base.defaultDailyCredits,
		creditsPerUsd: input.creditsPerUsd ?? base.creditsPerUsd,
	});
});

const applyCreditAndModelSettings = Effect.fn("McpConfig.applyCreditAndModelSettings")(function* (
	sql: PgClient.PgClient,
	actions: AdminActions.AdminActions["Service"],
	actor: AdminActions.Actor,
	input: OrgSettingsUpdate,
) {
	yield* applyCreditUpdate(sql, actions, actor, input);
	if (input.orgDailyCredits !== undefined) yield* actions.setOrgDailyCredits(actor, input.orgDailyCredits);
	if (input.pdfTextOnServer !== undefined) yield* actions.setPdfReading(actor, input.pdfTextOnServer);
	if (input.compactionModel !== undefined) yield* actions.setCompactionModel(actor, input.compactionModel);
	if (input.titleModel !== undefined) yield* actions.setTitleModel(actor, input.titleModel);
	if (input.suggestionsModel !== undefined) yield* actions.setSuggestionsModel(actor, input.suggestionsModel);
	if (input.suggestionsUseChatModel !== undefined) yield* actions.setSuggestionsUseChatModel(actor, input.suggestionsUseChatModel);
	if (input.autoCostTier !== undefined) yield* actions.setAutoCostTier(actor, input.autoCostTier);
});

const applyScheduleAndLimitSettings = Effect.fn("McpConfig.applyScheduleAndLimitSettings")(function* (
	actions: AdminActions.AdminActions["Service"],
	actor: AdminActions.Actor,
	input: OrgSettingsUpdate,
) {
	if (input.schedulesEnabled !== undefined) yield* actions.setSchedulesEnabled(actor, input.schedulesEnabled);
	if (input.maxSchedulesPerUser !== undefined) yield* actions.setMaxSchedulesPerUser(actor, input.maxSchedulesPerUser);
	if (input.timezone !== undefined) yield* actions.setTimezone(actor, input.timezone);
	if (input.maxFileMb !== undefined) yield* actions.setMaxFileMb(actor, input.maxFileMb);
	if (input.maxDocumentMb !== undefined) yield* actions.setMaxDocumentMb(actor, input.maxDocumentMb);
	if (input.appName !== undefined) yield* actions.setAppName(actor, input.appName);
});

const readSignInStatus = (actor: AdminActions.Actor) =>
	Effect.all(
		{
			microsoft: AdminActions.AdminActions.use((actions) => actions.microsoftSignIn),
			email: AdminActions.AdminActions.use((actions) => actions.emailSignIn(actor)),
		},
		{ concurrency: "unbounded" },
	).pipe(Effect.map((raw) => signInStatusSchema.parse(raw)));

function whenRequested<A, E, R>(needed: boolean, effect: Effect.Effect<A, E, R>): Effect.Effect<A | undefined, E, R> {
	return needed ? effect : Effect.succeed(undefined);
}

const readOrgSettings = Effect.fn("McpConfig.readOrgSettings")(function* (sections: ReadonlyArray<(typeof SETTINGS_SECTIONS)[number]>, ctx: McpCallContext) {
	const wanted = new Set(sections);
	const needSettingsPage = wanted.has("settings") || wanted.has("models");
	const [settingsPage, appName, signIn, email, chatTools] = yield* Effect.all(
		[
			whenRequested(
				needSettingsPage,
				AdminActions.AdminActions.use((actions) => actions.settings),
			),
			whenRequested(
				wanted.has("settings"),
				Branding.Branding.use((branding) => branding.appName),
			),
			whenRequested(wanted.has("sign_in"), readSignInStatus(ctx.actor)),
			whenRequested(wanted.has("email"), AdminActions.AdminActions.use((actions) => actions.emailSettings).pipe(Effect.map((raw) => emailStatus.parse(raw)))),
			whenRequested(wanted.has("chat_tools"), AdminActions.AdminActions.use((actions) => actions.tools).pipe(Effect.map((list) => list.map(compactChatTool)))),
		],
		{ concurrency: "unbounded" },
	);
	const result: Record<string, unknown> = {};
	if (wanted.has("settings") && settingsPage !== undefined) {
		const { models: _models, ...settingsWithoutModels } = settingsPage;
		result.settings = settingsWithoutModels;
		result.appName = appName;
	}
	if (signIn !== undefined) result.signIn = signIn;
	if (email !== undefined) result.email = email;
	if (chatTools !== undefined) result.chatTools = chatTools;
	if (wanted.has("models") && settingsPage !== undefined) result.models = settingsPage.models;
	return result;
});

/**
 * Org-admin configuration tools (`config` toolset): settings, branding, sign-in/email status,
 * private ZDR models, and built-in chat tool policies. Raw credentials stay UI-only.
 */
export const CONFIG_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_org_settings",
		toolset: "config",
		title: "Get organisation settings",
		description:
			"Returns org settings, sign-in/email status (secrets stripped), and built-in chat tool policies by default. Include `models` in `sections` to list available private ZDR models.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			sections: z
				.array(z.enum(SETTINGS_SECTIONS))
				.min(1)
				.max(5)
				.default([...DEFAULT_SECTIONS])
				.describe("Sections to return; omit `models` unless selecting a model override."),
		}),
		run: ({ sections }, ctx) => readOrgSettings(sections, ctx),
	}),

	defineMcpTool({
		name: "update_org_settings",
		toolset: "config",
		title: "Update organisation settings",
		description: "Atomically validates and updates org settings (credits, models, schedules, limits, app name) and/or built-in `chatTools` policies. Credentials stay UI-only.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: orgSettingsInput,
		run: (input, ctx) =>
			Effect.gen(function* () {
				yield* validateModelPatch(input);
				const sql = yield* PgClient.PgClient;
				const actions = yield* AdminActions.AdminActions;
				const updatedChatTools: AdminToolEntry[] = [];
				yield* sql.withTransaction(
					Effect.gen(function* () {
						yield* applyCreditAndModelSettings(sql, actions, ctx.actor, input);
						yield* applyScheduleAndLimitSettings(actions, ctx.actor, input);
						for (const tool of input.chatTools ?? []) {
							const updated = yield* actions.setTool(ctx.actor, tool.name, {
								...(tool.enabled !== undefined && { enabled: tool.enabled }),
								...(tool.config !== undefined && { config: tool.config }),
							});
							updatedChatTools.push(updated);
						}
					}),
				);
				const [settingsPage, appName] = yield* Effect.all([actions.settings, Branding.Branding.use((branding) => branding.appName)], { concurrency: "unbounded" });
				const { models: _models, ...settingsWithoutModels } = settingsPage;
				return {
					settings: settingsWithoutModels,
					appName,
					...(updatedChatTools.length > 0 && { chatTools: updatedChatTools.map(compactChatTool) }),
				};
			}),
	}),
];
