import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { MAX_BODY } from "../../shared/skill-file.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Skills from "../skills.ts";
import { defineMcpTool, McpToolError, type McpCallContext, type McpToolSpec } from "./tool.ts";

function skillFields(skill: Skills.SkillDetail, before?: Skills.SkillDetail) {
	const { id, name, description, automatic, enabled } = skill;
	return { id, name, description, automatic, enabled, ...(before !== undefined && { instructionsChanged: before.body !== skill.body }) };
}

/** Strips `source` (which duplicates `body` with YAML frontmatter for file downloads). */
function compactSkillDetail(skill: Skills.SkillDetail) {
	const { source: _source, ...rest } = skill;
	return rest;
}

function formatSkillSaveError(result: Extract<Skills.SaveResult, { ok: false }>): string {
	return result.errors !== undefined && result.errors.length > 0 ? `${result.error} ${result.errors.join(" ")}` : result.error;
}

const recordSkillEvent = (ctx: McpCallContext, action: string, details: Pick<AdminEvents.AdminEvent, "before" | "after">) =>
	AdminEvents.AdminEvents.use((events) => events.record({ actor: ctx.actor, action, ...details }));

const saveSkillSchema = z
	.strictObject({
		id: z.number().int().positive().optional().describe("Omit to create; pass to update an existing skill."),
		name: z.string().trim().max(200).optional(),
		description: z.string().max(2_000).optional(),
		automatic: z.boolean().optional(),
		body: z
			.string()
			.max(MAX_BODY * 2)
			.optional(),
		enabled: z.boolean().optional(),
		expectedUpdatedAt: z.string().datetime().optional().describe("Optimistic concurrency timestamp (update only)."),
	})
	.superRefine((value, ctx) => {
		if (value.id === undefined) {
			if (value.name === undefined) ctx.addIssue({ code: "custom", path: ["name"], message: "name is required when creating a skill." });
			if (value.description === undefined) ctx.addIssue({ code: "custom", path: ["description"], message: "description is required when creating a skill." });
			if (value.expectedUpdatedAt !== undefined) {
				ctx.addIssue({ code: "custom", path: ["expectedUpdatedAt"], message: "expectedUpdatedAt is only valid when updating a skill." });
			}
			return;
		}
		const hasChange = value.name !== undefined || value.description !== undefined || value.automatic !== undefined || value.body !== undefined || value.enabled !== undefined;
		if (!hasChange) ctx.addIssue({ code: "custom", message: "Provide at least one field to update." });
	});

const createSkill = Effect.fn("McpSkills.create")(function* (input: z.infer<typeof saveSkillSchema>, ctx: McpCallContext) {
	const result = yield* Skills.Skills.use((skills) =>
		skills.save(
			{
				name: input.name ?? "",
				description: input.description ?? "",
				automatic: input.automatic ?? true,
				body: input.body ?? "",
				enabled: input.enabled ?? false,
			},
			ctx.principal.id,
		),
	);
	if (!result.ok) return yield* new McpToolError({ message: formatSkillSaveError(result) });
	yield* recordSkillEvent(ctx, "create-skill", { after: skillFields(result.skill) });
	return compactSkillDetail(result.skill);
});

const toggleSkillEnabled = Effect.fn("McpSkills.toggleEnabled")(function* (id: number, enabled: boolean, ctx: McpCallContext) {
	const skill = Option.getOrUndefined(yield* Skills.Skills.use((skills) => skills.get(id)));
	const outcome = yield* Skills.Skills.use((skills) => skills.setEnabled(id, enabled, ctx.principal.id));
	if (outcome === "empty") return yield* new McpToolError({ message: "Write the instructions before you turn the skill on." });
	if (outcome !== "ok" || skill === undefined) return yield* new McpToolError({ message: "This skill was deleted." });
	yield* recordSkillEvent(ctx, enabled ? "enable-skill" : "disable-skill", { after: { id: skill.id, name: skill.name, enabled } });
	return { ok: true, id, enabled };
});

const updateSkill = Effect.fn("McpSkills.update")(function* (input: z.infer<typeof saveSkillSchema>, ctx: McpCallContext) {
	const id = input.id ?? 0;
	const onlyEnabledToggle =
		input.enabled !== undefined &&
		input.name === undefined &&
		input.description === undefined &&
		input.automatic === undefined &&
		input.body === undefined &&
		input.expectedUpdatedAt === undefined;
	if (onlyEnabledToggle) return yield* toggleSkillEnabled(id, input.enabled === true, ctx);

	const sql = yield* PgClient.PgClient;
	const outcome = yield* sql.withTransaction(
		Effect.gen(function* () {
			yield* sql`select 1 from skills where id = ${id} and deleted_at is null for update`;
			const beforeOpt = yield* Skills.Skills.use((skills) => skills.get(id));
			if (Option.isNone(beforeOpt)) return null;
			const existing = beforeOpt.value;
			const merged = {
				id,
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
	return compactSkillDetail(outcome.result.skill);
});

/**
 * Org-admin skills tools (`skills` toolset).
 */
export const SKILL_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_platform_skills",
		toolset: "skills",
		title: "Get platform skills",
		description:
			"Lists all platform skills (summaries without body) when `id` is omitted, or returns one platform skill including its full Markdown instructions when `id` is provided.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			id: z.number().int().positive().optional(),
		}),
		run: ({ id }) =>
			id === undefined
				? Skills.Skills.use((skills) => skills.list)
				: Effect.gen(function* () {
						const found = yield* Skills.Skills.use((skills) => skills.get(id));
						if (Option.isNone(found)) return yield* new McpToolError({ message: "This skill was deleted." });
						return compactSkillDetail(found.value);
					}),
	}),

	defineMcpTool({
		name: "save_platform_skill",
		toolset: "skills",
		title: "Create or update platform skill",
		description:
			"Creates a platform skill (omit `id`; defaults `automatic: true`, `enabled: false`) or updates one preserving omitted fields (including toggling `enabled`). Use delete_platform_skill to remove.",
		access: "org:admin",
		mode: "write",
		inputSchema: saveSkillSchema,
		run: (input, ctx) => (input.id === undefined ? createSkill(input, ctx) : updateSkill(input, ctx)),
	}),

	defineMcpTool({
		name: "delete_platform_skill",
		toolset: "skills",
		title: "Delete platform skill",
		description: "Deletes a platform skill by ID. Use save_platform_skill with `enabled: false` to disable without deleting.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.strictObject({
			id: z.number().int().positive(),
		}),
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
