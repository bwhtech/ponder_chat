import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { MAX_DOCUMENT_MB, MAX_FILE_MB, MIN_FILE_MB } from "../../shared/file-size.ts";
import { isTimeZone } from "../../shared/schedules.ts";
import { MAX_BODY } from "../../shared/skill-file.ts";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import { emailStatus, signInSettings } from "../admin/answers.ts";
import * as Branding from "../branding/Branding.ts";
import * as Models from "../models/Models.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import { defineMcpTool, McpToolError, type McpCallContext, type McpToolSpec } from "./tool.ts";

const credits = z.number().int().min(0).max(1_000_000);

const orgSettingsInput = z.object({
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
});

type OrgSettingsUpdate = z.infer<typeof orgSettingsInput>;

const createSkillInputSchema = z.object({
	name: z.string().trim().max(200),
	description: z.string().max(2_000),
	automatic: z.boolean().default(true),
	body: z
		.string()
		.max(MAX_BODY * 2)
		.default(""),
	enabled: z.boolean().default(false),
});

/** Partial update schema with NO defaults so omitted fields keep their saved values. */
const updateSkillInputSchema = z.object({
	id: z.number().int().positive(),
	name: z.string().trim().max(200).optional(),
	description: z.string().max(2_000).optional(),
	automatic: z.boolean().optional(),
	body: z
		.string()
		.max(MAX_BODY * 2)
		.optional(),
	enabled: z.boolean().optional(),
	expectedUpdatedAt: z.string().datetime().optional(),
});

const signInStatusSchema = signInSettings.pick({ email: true, microsoft: true });

function skillFields(skill: Skills.SkillDetail, before?: Skills.SkillDetail) {
	const { id, name, description, automatic, enabled } = skill;
	return { id, name, description, automatic, enabled, ...(before !== undefined && { instructionsChanged: before.body !== skill.body }) };
}

function formatSkillSaveError(result: Extract<Skills.SaveResult, { ok: false }>): string {
	return result.errors !== undefined && result.errors.length > 0 ? `${result.error} ${result.errors.join(" ")}` : result.error;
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

const recordSkillEvent = (ctx: McpCallContext, action: string, details: Pick<AdminEvents.AdminEvent, "before" | "after">) =>
	AdminEvents.AdminEvents.use((events) => events.record({ actor: ctx.actor, action, ...details }));

/**
 * Org-admin settings, branding, sign-in/email status, built-in tools, and org skills tools.
 * Raw credential mutations (OpenRouter API key, SMTP password, Microsoft secret/SSO lockout)
 * and binary logo uploads intentionally stay UI-only.
 */
export const CONFIG_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_org_settings",
		title: "Get organisation settings",
		description: "Returns organisation settings, admins list, OpenRouter key status (never the key), available private ZDR models, and configured app name.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () =>
			Effect.all(
				{
					settings: AdminActions.AdminActions.use((actions) => actions.settings),
					appName: Branding.Branding.use((branding) => branding.appName),
				},
				{ concurrency: "unbounded" },
			),
	}),

	defineMcpTool({
		name: "get_sign_in_status",
		title: "Get sign-in configuration status",
		description: "Returns Microsoft SSO and email sign-in status (filtered through the secret allow-list; never returns client secrets).",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: (_input, ctx) =>
			Effect.map(
				Effect.all(
					{
						microsoft: AdminActions.AdminActions.use((actions) => actions.microsoftSignIn),
						email: AdminActions.AdminActions.use((actions) => actions.emailSignIn(ctx.actor)),
					},
					{ concurrency: "unbounded" },
				),
				(raw) => signInStatusSchema.parse(raw),
			),
	}),

	defineMcpTool({
		name: "get_email_status",
		title: "Get outgoing email status",
		description: "Returns outgoing email sender configuration status (filtered through the secret allow-list; never returns SMTP passwords).",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () =>
			Effect.map(
				AdminActions.AdminActions.use((actions) => actions.emailSettings),
				(raw) => emailStatus.parse(raw),
			),
	}),

	defineMcpTool({
		name: "update_org_settings",
		title: "Update organisation settings",
		description:
			"Atomically validates and updates one or more organisation-level settings (credits, models, auto cost tier, schedules, timezone, file limits, PDF reading, or app name).",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: orgSettingsInput,
		run: (input, ctx) =>
			Effect.gen(function* () {
				yield* validateModelPatch(input);
				const sql = yield* PgClient.PgClient;
				const actions = yield* AdminActions.AdminActions;
				yield* sql.withTransaction(
					Effect.gen(function* () {
						yield* applyCreditAndModelSettings(sql, actions, ctx.actor, input);
						yield* applyScheduleAndLimitSettings(actions, ctx.actor, input);
					}),
				);
				const [settings, appName] = yield* Effect.all([actions.settings, Branding.Branding.use((branding) => branding.appName)], { concurrency: "unbounded" });
				return { settings, appName };
			}),
	}),

	defineMcpTool({
		name: "list_tools",
		title: "List built-in chat tools",
		description: "Lists every built-in chat tool, its org-level enabled state, policy config, and setup readiness.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () => AdminActions.AdminActions.use((actions) => actions.tools),
	}),

	defineMcpTool({
		name: "update_tool_policy",
		title: "Update built-in tool policy",
		description: "Enables/disables a built-in chat tool for the organisation or updates its policy configuration.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z
			.object({
				name: z.string().trim().min(1).max(120).describe("Built-in tool name from list_tools."),
				enabled: z.boolean().optional(),
				config: z.record(z.string(), z.unknown()).optional(),
			})
			.refine((value) => value.enabled !== undefined || value.config !== undefined, "Provide enabled, config, or both."),
		run: ({ name, enabled, config }, ctx) =>
			AdminActions.AdminActions.use((actions) => actions.setTool(ctx.actor, name, { ...(enabled !== undefined && { enabled }), ...(config !== undefined && { config }) })),
	}),

	defineMcpTool({
		name: "list_skills",
		title: "List organisation skills",
		description: "Lists all organisation skills with their IDs, names, descriptions, automatic flags, and enabled states.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () => Skills.Skills.use((skills) => skills.list),
	}),

	defineMcpTool({
		name: "get_skill",
		title: "Get organisation skill",
		description: "Returns one organisation skill including its full Markdown instructions body.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({ id: z.number().int().positive() }),
		run: ({ id }) =>
			Effect.gen(function* () {
				const found = yield* Skills.Skills.use((skills) => skills.get(id));
				if (Option.isNone(found)) return yield* new McpToolError({ message: "This skill was deleted." });
				return found.value;
			}),
	}),

	defineMcpTool({
		name: "create_skill",
		title: "Create organisation skill",
		description: "Creates a new organisation skill.",
		access: "org:admin",
		mode: "write",
		inputSchema: createSkillInputSchema,
		run: (input, ctx) =>
			Effect.gen(function* () {
				const result = yield* Skills.Skills.use((skills) => skills.save(input, ctx.principal.id));
				if (!result.ok) return yield* new McpToolError({ message: formatSkillSaveError(result) });
				yield* recordSkillEvent(ctx, "create-skill", { after: skillFields(result.skill) });
				return result.skill;
			}),
	}),

	defineMcpTool({
		name: "update_skill",
		title: "Update organisation skill",
		description: "Updates an existing organisation skill by ID. Omitted fields keep their current values. Pass expectedUpdatedAt for optimistic concurrency control.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: updateSkillInputSchema,
		run: (input, ctx) =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const outcome = yield* sql.withTransaction(
					Effect.gen(function* () {
						// Serialize concurrent partial updates on the skill row so same-millisecond saves cannot clobber omitted fields.
						yield* sql`select 1 from skills where id = ${input.id} and deleted_at is null for update`;
						const beforeOpt = yield* Skills.Skills.use((skills) => skills.get(input.id));
						if (Option.isNone(beforeOpt)) return null;
						const existing = beforeOpt.value;
						const merged = {
							id: input.id,
							name: input.name ?? existing.name,
							description: input.description ?? existing.description,
							automatic: input.automatic ?? existing.automatic,
							body: input.body ?? existing.body,
							enabled: input.enabled ?? existing.enabled,
							expectedUpdatedAt: input.expectedUpdatedAt ?? existing.updatedAt,
						};
						const saved = yield* Skills.Skills.use((skills) => skills.save(merged, ctx.principal.id));
						return { before: existing, result: saved };
					}),
				);
				if (outcome === null) return yield* new McpToolError({ message: "This skill was deleted." });
				if (!outcome.result.ok) return yield* new McpToolError({ message: formatSkillSaveError(outcome.result) });
				yield* recordSkillEvent(ctx, "update-skill", { before: skillFields(outcome.before), after: skillFields(outcome.result.skill, outcome.before) });
				return outcome.result.skill;
			}),
	}),

	defineMcpTool({
		name: "set_skill_enabled",
		title: "Enable or disable skill",
		description: "Turns an organisation skill on or off for everyone.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({ id: z.number().int().positive(), enabled: z.boolean() }),
		run: ({ id, enabled }, ctx) =>
			Effect.gen(function* () {
				const skill = Option.getOrUndefined(yield* Skills.Skills.use((skills) => skills.get(id)));
				const outcome = yield* Skills.Skills.use((skills) => skills.setEnabled(id, enabled, ctx.principal.id));
				if (outcome === "empty") return yield* new McpToolError({ message: "Write the instructions before you turn the skill on." });
				if (outcome !== "ok" || skill === undefined) return yield* new McpToolError({ message: "This skill was deleted." });
				yield* recordSkillEvent(ctx, enabled ? "enable-skill" : "disable-skill", { after: { id: skill.id, name: skill.name, enabled } });
				return { ok: true, id, enabled };
			}),
	}),

	defineMcpTool({
		name: "delete_skill",
		title: "Delete organisation skill",
		description: "Deletes an organisation skill by ID.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({ id: z.number().int().positive() }),
		run: ({ id }, ctx) =>
			Effect.gen(function* () {
				const skill = Option.getOrUndefined(yield* Skills.Skills.use((skills) => skills.get(id)));
				if (skill === undefined) return yield* new McpToolError({ message: "This skill was deleted." });
				const removed = yield* Skills.Skills.use((skills) => skills.remove(id, ctx.principal.id));
				if (!removed) return yield* new McpToolError({ message: "This skill was deleted." });
				yield* recordSkillEvent(ctx, "delete-skill", { before: skillFields(skill) });
				return { ok: true, id };
			}),
	}),
];
