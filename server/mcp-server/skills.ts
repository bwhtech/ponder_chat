import { memorySkillFiles, type SkillCatalog, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { McpToolset } from "../../shared/mcp-auth.ts";
import type { McpFeatures, McpToolFilter, McpToolSpec } from "./tool.ts";

/**
 * SEP-2640 (`io.modelcontextprotocol/skills`) skill catalog served over `/mcp`.
 * Ships the built-in `platform-admin` maintenance skill tailored to the configured
 * white-label app name and the caller's actually enabled tools, scopes, and features.
 */

export const PLATFORM_ADMIN_SKILL_URI = "skill://platform-admin/SKILL.md";

const MAX_CACHED_CATALOGS = 64;
const DESTRUCTIVE_NAMES = new Set(["remove_invite", "ban_user", "revoke_user_access", "remove_team_members", "delete_team", "delete_platform_skill"]);
const catalogCache = new Map<string, Promise<SkillCatalog>>();

export type McpSkillContext = {
	readonly appName: string;
	readonly tools: readonly McpToolSpec[];
	readonly features: McpFeatures;
	readonly filter: McpToolFilter;
};

type SkillSlice = {
	readonly appName: string;
	readonly names: ReadonlySet<string>;
	readonly toolsets: ReadonlySet<McpToolset>;
	readonly hasWrites: boolean;
	readonly readOnlyParam: boolean;
	readonly features: McpFeatures;
};

function toSlice(ctx: McpSkillContext): SkillSlice {
	return {
		appName: ctx.appName,
		names: new Set(ctx.tools.map((tool) => tool.name)),
		toolsets: new Set(ctx.tools.map((tool) => tool.toolset)),
		hasWrites: ctx.tools.some((tool) => tool.mode === "write"),
		readOnlyParam: ctx.filter.readOnly,
		features: ctx.features,
	};
}

function sessionModeLabel(slice: SkillSlice): string {
	if (slice.hasWrites) return "read and write";
	if (slice.readOnlyParam) return "read-only (?read_only=true)";
	return "read-only (mcp:read token)";
}

function quickMapLine(slice: SkillSlice, toolset: McpToolset): string[] {
	const { names } = slice;
	switch (toolset) {
		case "reports":
			return [
				"- Health, spend, and pending counts: `get_usage_overview`",
				"- Audit trail: `list_admin_activity`",
				names.has("get_document_log") ? "- Org-open Workspaces & Source logs: `list_org_workspaces`, `get_document_log`" : "- Org-open Workspaces: `list_org_workspaces`",
			];
		case "people":
			return slice.hasWrites
				? [
						"- People & credit requests: `list_people`, `get_person`, `list_credit_requests`",
						"- Invites & credits: `invite_people`, `remove_invite`, `adjust_credits`, `decide_credit_requests`",
						"- Roles & moderation: `update_user`, `ban_user`, `revoke_user_access`",
					]
				: ["- People & credit requests (read-only): `list_people`, `get_person`, `list_credit_requests`"];
		case "teams":
			return [slice.hasWrites ? "- Teams: `get_teams`, `save_team`, `set_team_members`, `remove_team_members`, `delete_team`" : "- Teams (read-only): `get_teams`"];
		case "config":
			return [slice.hasWrites ? "- Org settings & built-in Tools: `get_org_settings`, `update_org_settings`" : "- Org settings & built-in Tools (read-only): `get_org_settings`"];
		case "skills":
			return [
				slice.hasWrites ? "- Platform skills: `get_platform_skills`, `save_platform_skill`, `delete_platform_skill`" : "- Platform skills (read-only): `get_platform_skills`",
			];
	}
}

function buildOverviewSkill(slice: SkillSlice): string {
	const modeText = sessionModeLabel(slice);
	const orderedToolsets: McpToolset[] = ["reports", "people", "teams", "config", "skills"];
	const quickMap = orderedToolsets.filter((ts) => slice.toolsets.has(ts)).flatMap((ts) => quickMapLine(slice, ts));

	return [
		"---",
		"name: platform-admin",
		`description: Operational playbooks and safety checklists for administering ${slice.appName} via MCP (${modeText}).`,
		"---",
		"",
		`# ${slice.appName} Platform Admin`,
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

function workflowSection(slice: SkillSlice, toolset: McpToolset): string[] {
	switch (toolset) {
		case "reports":
			return [
				"## 1. Daily Health & Audit Triage",
				"- Call `get_usage_overview` (defaults to 14 days, top 25 people) to review spend, model breakdown, feedback, `pendingRequests`, and `pendingInvites`.",
				'- Call `list_admin_activity` with `person` or cursor `before` to inspect recent admin changes (MCP actions carry `via: "mcp"` and `clientId`).',
				slice.names.has("get_document_log")
					? "- Call `list_org_workspaces` for org-open Workspaces and anonymized private totals, then `get_document_log` for any failed org-open Source."
					: "- Call `list_org_workspaces` for org-open Workspaces and anonymized private totals.",
				"",
			];
		case "people": {
			const lines = [
				"## 2. People, Credits & Moderation",
				"- Start with `list_people` (filter by `status`, `role`, or `query`) and `get_person` for 30-day usage, active sessions, and pending org invites.",
			];
			if (slice.hasWrites) {
				lines.push(
					"- Onboarding: call `invite_people` (`sendEmail: false` by default; pass `resendExisting: true` to resend pending invite emails). Cancel unused invites with `remove_invite`.",
					'- Credits: review `list_credit_requests` (`status: "pending"`) and answer via `decide_credit_requests`. Use `adjust_credits` (`daily_limit` or `extra_today`) for proactive changes.',
					slice.features.microsoftEnabled
						? "- Moderation: use `update_user` for role changes or unbans; use `revoke_user_access` (`sessions` or `microsoft`) without banning; use `ban_user` to block sign-in and revoke all tokens."
						: "- Moderation: use `update_user` for role changes or unbans; use `revoke_user_access` (`sessions`) without banning; use `ban_user` to block sign-in and revoke all tokens.",
				);
			}
			lines.push("");
			return lines;
		}
		case "teams": {
			const lines = [
				"## 3. Team Maintenance",
				"- Call `get_teams` without `teamId` to list teams, then `get_teams({ teamId })` for members, pending invites, and Workspace grant counts.",
			];
			if (slice.hasWrites) {
				lines.push(
					"- Create, rename, archive (`archived: true`), or restore (`archived: false`) via `save_team`.",
					"- Manage members and pending team invites in batches via `set_team_members` and `remove_team_members` (both accept user IDs and emails).",
					"- Permanently delete only already-archived teams via `delete_team`.",
				);
			}
			lines.push("");
			return lines;
		}
		case "config": {
			const lines = [
				"## 4. Org Settings & Built-in Chat Tools",
				'- Call `get_org_settings` for settings, sign-in/email status, and built-in chat Tool policies. Include `"models"` in `sections` only when choosing a private ZDR model override.',
			];
			if (slice.hasWrites) {
				lines.push("- Apply settings and `chatTools` policy changes atomically via `update_org_settings` after checking valid model IDs and Tool names.");
			}
			lines.push("");
			return lines;
		}
		case "skills": {
			const lines = ["## 5. Platform Skills", "- Call `get_platform_skills` (omit `id` for summaries; pass `id` for full Markdown instructions)."];
			if (slice.hasWrites) {
				lines.push(
					"- Create or update via `save_platform_skill` (pass `expectedUpdatedAt` from `get_platform_skills` to avoid clobbering concurrent edits; omit unchanged fields).",
					"- Prefer disabling (`save_platform_skill({ id, enabled: false })`) over `delete_platform_skill` when reversible.",
				);
			}
			lines.push("");
			return lines;
		}
	}
}

function buildWorkflowsRef(slice: SkillSlice): string {
	const orderedToolsets: McpToolset[] = ["reports", "people", "teams", "config", "skills"];
	const sections = orderedToolsets.filter((ts) => slice.toolsets.has(ts)).flatMap((ts) => workflowSection(slice, ts));
	return [`# ${slice.appName} Admin Workflows`, "", ...sections].join("\n").trimEnd();
}

function buildSafetyRef(slice: SkillSlice): string {
	const destructive = [...slice.names].filter((name) => DESTRUCTIVE_NAMES.has(name));
	return [
		`# ${slice.appName} Safety & Privacy Checklist`,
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

/** Builds (and caches) the SEP-2640 `SkillCatalog` tailored to the caller's enabled tools and app name. */
export function skillsCatalogFor(ctx: McpSkillContext): Promise<SkillCatalog> {
	const key = cacheKeyOf(ctx);
	const cached = catalogCache.get(key);
	if (cached !== undefined) return cached;

	const slice = toSlice(ctx);
	const files: Record<string, string> =
		ctx.tools.length === 0
			? {}
			: {
					"platform-admin/SKILL.md": buildOverviewSkill(slice),
					"platform-admin/references/workflows.md": buildWorkflowsRef(slice),
					"platform-admin/references/safety.md": buildSafetyRef(slice),
				};

	const loaded = SkillsExtension.load(memorySkillFiles(files), { strict: true });
	if (catalogCache.size >= MAX_CACHED_CATALOGS) {
		const oldest = catalogCache.keys().next().value;
		if (oldest !== undefined) catalogCache.delete(oldest);
	}
	catalogCache.set(key, loaded);
	return loaded;
}
