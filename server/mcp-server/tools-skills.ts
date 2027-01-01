import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { MAX_BODY } from "../../shared/skill-file.ts";
import * as AdminActions from "../admin/AdminActions.ts";
import * as Skills from "../skills.ts";
import { defineMcpTool, McpToolError, type McpCallContext, type McpToolSpec, type ToolsetDef } from "./tool.ts";

/** Strips `source` (which duplicates `body` with YAML frontmatter for file downloads). */
function compactSkillDetail(skill: Skills.SkillDetail) {
	const { source: _source, ...rest } = skill;
	return rest;
}

function formatSkillSaveError(result: Extract<Skills.SaveResult, { ok: false }>): string {
	return result.errors !== undefined && result.errors.length > 0 ? `${result.error} ${result.errors.join(" ")}` : result.error;
}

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

function isEnabledOnlyToggle(input: z.infer<typeof saveSkillSchema>): boolean {
	return (
		input.enabled !== undefined &&
		input.name === undefined &&
		input.description === undefined &&
		input.automatic === undefined &&
		input.body === undefined &&
		input.expectedUpdatedAt === undefined
	);
}

const createNewSkill = Effect.fnUntraced(function* (actions: AdminActions.AdminActions["Service"], input: z.infer<typeof saveSkillSchema>, ctx: McpCallContext) {
	const created = yield* actions.createSkill(ctx.actor, {
		name: input.name ?? "",
		description: input.description ?? "",
		automatic: input.automatic ?? true,
		body: input.body ?? "",
		enabled: input.enabled ?? false,
	});
	if (!created.ok) return yield* new McpToolError({ message: formatSkillSaveError(created) });
	return compactSkillDetail(created.skill);
});

const toggleSkillEnabled = Effect.fnUntraced(function* (actions: AdminActions.AdminActions["Service"], id: number, enabled: boolean, ctx: McpCallContext) {
	const outcome = yield* actions.setSkillEnabled(ctx.actor, id, enabled);
	if (outcome === "empty") return yield* new McpToolError({ message: "Write the instructions before you turn the skill on." });
	if (outcome !== "ok") return yield* new McpToolError({ message: "This skill was deleted." });
	return { ok: true, id, enabled };
});

const savePlatformSkill = Effect.fn("McpSkills.save")(function* (input: z.infer<typeof saveSkillSchema>, ctx: McpCallContext) {
	const actions = yield* AdminActions.AdminActions;
	if (input.id === undefined) return yield* createNewSkill(actions, input, ctx);
	if (isEnabledOnlyToggle(input)) return yield* toggleSkillEnabled(actions, input.id, input.enabled === true, ctx);
	const { id, ...changes } = input;
	const updated = yield* actions.updateSkill(ctx.actor, id, changes);
	if (!updated.ok) return yield* new McpToolError({ message: formatSkillSaveError(updated) });
	return compactSkillDetail(updated.skill);
});

/**
 * Org-admin Platform Skills tools (`skills` toolset). Crosses only `Skills` (reads) & `AdminActions` (writes).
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
		run: (input, ctx) => savePlatformSkill(input, ctx),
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
				const removed = yield* AdminActions.AdminActions.use((actions) => actions.deleteSkill(ctx.actor, id));
				if (!removed) return yield* new McpToolError({ message: "This skill was deleted." });
				return { ok: true, id };
			}),
	}),
];

export const SKILLS_TOOLSET: ToolsetDef = {
	id: "skills",
	tools: SKILL_TOOLS,
	summarize: ({ hasWrites }) => (hasWrites ? "skills (inspect, create/update, delete platform skills)" : "skills (read-only platform skills inspection)"),
	quickMapLines: ({ hasWrites }) => [
		hasWrites ? "- Platform skills: `get_platform_skills`, `save_platform_skill`, `delete_platform_skill`" : "- Platform skills (read-only): `get_platform_skills`",
	],
	workflowSection: ({ hasWrites }) => {
		const lines = ["## 5. Platform Skills", "- Call `get_platform_skills` (omit `id` for summaries; pass `id` for full Markdown instructions)."];
		if (hasWrites) {
			lines.push(
				"- Create or update via `save_platform_skill` (pass `expectedUpdatedAt` from `get_platform_skills` to avoid clobbering concurrent edits; omit unchanged fields).",
				"- Prefer disabling (`save_platform_skill({ id, enabled: false })`) over `delete_platform_skill` when reversible.",
			);
		}
		lines.push("");
		return lines;
	},
};
