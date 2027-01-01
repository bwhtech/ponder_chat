import { MCP_TOOLSETS, type McpToolset, type PermissionRequirement } from "../../shared/mcp-auth.ts";
import * as Access from "../auth/Access.ts";
import { ALL_MCP_FEATURES, EMPTY_MCP_FILTER, isToolAllowed, type McpAccessCheck, type McpFeatures, type McpToolFilter, type McpToolSpec } from "./tool.ts";
import { CONFIG_TOOLS } from "./tools-config.ts";
import { PEOPLE_TOOLS } from "./tools-people.ts";
import { REPORT_TOOLS } from "./tools-reports.ts";
import { SKILL_TOOLS } from "./tools-skills.ts";
import { TEAM_TOOLS } from "./tools-teams.ts";

/**
 * Complete catalog of MCP tools served at /mcp (24 tools across 5 toolsets).
 */
export const ALL_MCP_TOOLS: readonly McpToolSpec[] = [...REPORT_TOOLS, ...PEOPLE_TOOLS, ...TEAM_TOOLS, ...CONFIG_TOOLS, ...SKILL_TOOLS];

const TOOLS_BY_NAME = new Map<string, McpToolSpec>(ALL_MCP_TOOLS.map((tool) => [tool.name, tool]));
const VALID_TOOLSETS = new Set<string>(MCP_TOOLSETS);

/** Distinct app permission requirements present across the registered MCP tools. */
export const REGISTERED_ACCESS_REQUIREMENTS: readonly PermissionRequirement[] = [...new Set(ALL_MCP_TOOLS.map((tool) => tool.access))];

/** Looks up a registered MCP tool by its exact name. */
export function findToolByName(name: string): McpToolSpec | undefined {
	return TOOLS_BY_NAME.get(name);
}

/** Tools visible and callable for this caller after role, OAuth scope, feature flags, and query narrowing. */
export function toolsFor(check: McpAccessCheck): McpToolSpec[] {
	return ALL_MCP_TOOLS.filter((tool) => isToolAllowed(tool, check));
}

/** True when the principal currently qualifies for at least one registered MCP tool. */
export function canUseAnyMcpTool(principal: Access.Principal): boolean {
	return Access.canAny(principal, REGISTERED_ACCESS_REQUIREMENTS);
}

export type ParsedMcpFilter = { readonly ok: true; readonly filter: McpToolFilter } | { readonly ok: false; readonly message: string };

function parseReadOnlyParam(raw: string | null): { ok: true; value: boolean } | { ok: false; message: string } {
	if (raw === null) return { ok: true, value: false };
	const normalized = raw.trim().toLowerCase();
	if (normalized === "true" || normalized === "1") return { ok: true, value: true };
	if (normalized === "false" || normalized === "0") return { ok: true, value: false };
	return { ok: false, message: 'Invalid read_only query parameter. Use "true" or "false".' };
}

function parseToolsetsParam(params: readonly string[]): { ok: true; value: ReadonlySet<McpToolset> | null } | { ok: false; message: string } {
	if (params.length === 0) return { ok: true, value: null };
	const names = params
		.flatMap((chunk) => chunk.split(","))
		.map((item) => item.trim().toLowerCase())
		.filter((item) => item !== "");
	if (names.length === 0) {
		return { ok: false, message: `Empty toolsets parameter. Valid toolsets: ${MCP_TOOLSETS.join(", ")}.` };
	}
	const unknown = names.filter((name) => !VALID_TOOLSETS.has(name));
	if (unknown.length > 0) {
		return { ok: false, message: `Unknown toolset(s): ${unknown.join(", ")}. Valid toolsets: ${MCP_TOOLSETS.join(", ")}.` };
	}
	return { ok: true, value: new Set(names as McpToolset[]) };
}

/** Parses optional `?read_only=true&toolsets=reports,people` narrowing parameters from a `/mcp` URL. */
export function parseMcpFilter(url: string): ParsedMcpFilter {
	const searchParams = new URL(url).searchParams;
	const readOnly = parseReadOnlyParam(searchParams.get("read_only"));
	if (!readOnly.ok) return readOnly;
	const toolsets = parseToolsetsParam(searchParams.getAll("toolsets"));
	if (!toolsets.ok) return toolsets;
	return { ok: true, filter: { readOnly: readOnly.value, toolsets: toolsets.value } };
}

function describeToolset(toolset: McpToolset, names: ReadonlySet<string>, hasWrite: boolean, features: McpFeatures): string {
	switch (toolset) {
		case "reports":
			return names.has("get_document_log") ? "reports (usage overview, audit activity, org workspaces, document logs)" : "reports (usage overview, audit activity, org workspaces)";
		case "people":
			if (!hasWrite) return "people (directory, person detail, credit requests)";
			return features.microsoftEnabled
				? "people (directory, invites, credits, roles, bans, session/Microsoft access revocation)"
				: "people (directory, invites, credits, roles, bans, session revocation)";
		case "teams":
			return hasWrite ? "teams (inspect, create/update/archive, members, delete)" : "teams (read-only inspection)";
		case "config":
			return hasWrite ? "config (read and update org settings and built-in chat tool policies)" : "config (org settings, sign-in/email status, chat tools)";
		case "skills":
			return hasWrite ? "skills (inspect, create/update, delete platform skills)" : "skills (read-only platform skills inspection)";
	}
}

export type InstructionsInput = {
	readonly appName: string;
	readonly tools: readonly McpToolSpec[];
	readonly filter?: McpToolFilter;
	readonly features?: McpFeatures;
};

/** Generates server `instructions` strictly matching the caller's enabled tools, never referencing hidden tools. */
export function buildServerInstructions({ appName, tools, filter = EMPTY_MCP_FILTER, features = ALL_MCP_FEATURES }: InstructionsInput): string {
	const names = new Set(tools.map((tool) => tool.name));
	const hasWrites = tools.some((tool) => tool.mode === "write");
	const activeToolsets = MCP_TOOLSETS.filter((toolset) => tools.some((tool) => tool.toolset === toolset));
	const summaries = activeToolsets.map((toolset) =>
		describeToolset(
			toolset,
			names,
			tools.some((tool) => tool.toolset === toolset && tool.mode === "write"),
			features,
		),
	);

	let modeLine = "Read-only access is active for this token.";
	if (hasWrites) modeLine = "Read and write tools are enabled for this session.";
	else if (filter.readOnly) modeLine = "Read-only mode is active via ?read_only=true.";

	const parts = [`Administrative MCP server for ${appName}.`, modeLine];
	if (summaries.length > 0) {
		parts.push(`Enabled toolsets: ${summaries.join("; ")}.`);
		parts.push("Load the platform-admin MCP skill (skills/list -> skill://platform-admin/SKILL.md) for maintenance playbooks and safety checklists.");
	} else {
		parts.push("No tools match the active filter for this session.");
	}
	parts.push("Chat messages, thread contents, private workspaces, and raw credentials are never exposed.");
	return parts.join(" ");
}
