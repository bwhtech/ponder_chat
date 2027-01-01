import { memorySkillFiles, type SkillCatalog, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { McpFeatures, McpToolFilter, McpToolSpec, ToolsetDef, ToolsetRenderContext } from "./tool.ts";

/**
 * SEP-2640 (`io.modelcontextprotocol/skills`) skill catalog builder served over `/mcp`.
 * Composes the built-in `platform-admin` maintenance skill from each toolset's co-located
 * metadata, tailored to the configured white-label app name and the caller's enabled tools.
 * Each `McpServer` instance owns its own bounded cache (no module-level mutable state).
 */

export const PLATFORM_ADMIN_SKILL_URI = "skill://platform-admin/SKILL.md";

const MAX_CACHED_CATALOGS = 64;
const DESTRUCTIVE_NAMES = new Set(["remove_invite", "ban_user", "revoke_user_access", "remove_team_members", "delete_team", "delete_platform_skill"]);

export type McpSkillContext = {
	readonly appName: string;
	readonly tools: readonly McpToolSpec[];
	readonly features: McpFeatures;
	readonly filter: McpToolFilter;
};

function renderContextFor(toolset: ToolsetDef, tools: readonly McpToolSpec[], features: McpFeatures): ToolsetRenderContext | null {
	const matching = tools.filter((tool) => tool.toolset === toolset.id);
	if (matching.length === 0) return null;
	return {
		names: new Set(matching.map((tool) => tool.name)),
		hasWrites: matching.some((tool) => tool.mode === "write"),
		features,
	};
}

function sessionModeLabel(hasWrites: boolean, readOnlyParam: boolean): string {
	if (hasWrites) return "read and write";
	if (readOnlyParam) return "read-only (?read_only=true)";
	return "read-only (mcp:read token)";
}

function buildOverviewSkill(toolsets: readonly ToolsetDef[], ctx: McpSkillContext): string {
	const hasWrites = ctx.tools.some((tool) => tool.mode === "write");
	const modeText = sessionModeLabel(hasWrites, ctx.filter.readOnly);
	const quickMap = toolsets.flatMap((toolset) => {
		const render = renderContextFor(toolset, ctx.tools, ctx.features);
		return render === null ? [] : [...toolset.quickMapLines(render)];
	});

	return [
		"---",
		"name: platform-admin",
		`description: Operational playbooks and safety checklists for administering ${ctx.appName} via MCP (${modeText}).`,
		"---",
		"",
		`# ${ctx.appName} Platform Admin`,
		"",
		`Active session scope: **${modeText}**.`,
		"",
		"## Tool Map (Enabled in This Session)",
		...quickMap,
		"",
		"## Core Operating Rules",
		"- Read live state before mutating; never assume IDs, roles, or current limits.",
		"- Prefer batch calls (`invite_people`, `adjust_credits`, `decide_credit_requests`, `set_team_members`, `remove_team_members`) over one-by-one loops.",
		"- Read `references/workflows.md` for step-by-step maintenance playbooks.",
		"- Read `references/safety.md` before any destructive or high-impact change.",
	].join("\n");
}

function buildWorkflowsRef(toolsets: readonly ToolsetDef[], ctx: McpSkillContext): string {
	const sections = toolsets.flatMap((toolset) => {
		const render = renderContextFor(toolset, ctx.tools, ctx.features);
		return render === null ? [] : [...toolset.workflowSection(render)];
	});
	return [`# ${ctx.appName} Admin Workflows`, "", ...sections].join("\n").trimEnd();
}

function buildSafetyRef(ctx: McpSkillContext): string {
	const destructive = ctx.tools.map((tool) => tool.name).filter((name) => DESTRUCTIVE_NAMES.has(name));
	return [
		`# ${ctx.appName} Safety & Privacy Checklist`,
		"",
		"## Privacy Boundaries (Enforced by Server)",
		"- Chat messages, thread contents, private Workspace names/errors, and private Workspace invitations are never exposed via MCP.",
		"- Raw credentials (OpenRouter API key, SMTP password, Microsoft client secret) and binary logos are UI-only and never accepted or returned in MCP arguments or outputs.",
		"",
		"## Change Safety",
		destructive.length > 0
			? `- Confirm intent explicitly before calling destructive tools in this session: ${destructive.map((name) => `\`${name}\``).join(", ")}.`
			: "- This session is read-only; no state-mutating tools are enabled.",
		"- Server enforces strict schemas: pass only documented fields; unknown arguments are rejected before touching backend state.",
		"- Responses are compacted and capped at 32 KB: if `truncated: true` appears, narrow filters or paginate with `limit`/`offset`/`before`.",
	].join("\n");
}

function cacheKeyOf(ctx: McpSkillContext): string {
	const toolNames = ctx.tools.map((tool) => tool.name).join(",");
	return `${ctx.appName}|${ctx.filter.readOnly ? "1" : "0"}|${ctx.features.ragEnabled ? "1" : "0"}|${ctx.features.microsoftEnabled ? "1" : "0"}|${toolNames}`;
}

/** Creates an instance-local bounded cache of SEP-2640 `SkillCatalog` instances for one `McpServer`. */
export function makeSkillsCatalogCache(toolsets: readonly ToolsetDef[]) {
	const cache = new Map<string, Promise<SkillCatalog>>();

	return (ctx: McpSkillContext): Promise<SkillCatalog> => {
		const key = cacheKeyOf(ctx);
		const cached = cache.get(key);
		if (cached !== undefined) return cached;

		const files: Record<string, string> =
			ctx.tools.length === 0
				? {}
				: {
						"platform-admin/SKILL.md": buildOverviewSkill(toolsets, ctx),
						"platform-admin/references/workflows.md": buildWorkflowsRef(toolsets, ctx),
						"platform-admin/references/safety.md": buildSafetyRef(ctx),
					};

		const loaded = SkillsExtension.load(memorySkillFiles(files), { strict: true });
		if (cache.size >= MAX_CACHED_CATALOGS) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.set(key, loaded);
		return loaded;
	};
}
