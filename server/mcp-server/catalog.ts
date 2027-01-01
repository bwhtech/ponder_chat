import type { PermissionRequirement } from "../../shared/mcp-auth.ts";
import * as Access from "../auth/Access.ts";
import { isToolAllowed, type McpToolSpec } from "./tool.ts";
import { CONFIG_TOOLS } from "./tools-config.ts";
import { PEOPLE_TOOLS } from "./tools-people.ts";
import { REPORT_TOOLS } from "./tools-reports.ts";
import { TEAM_TOOLS } from "./tools-teams.ts";

/**
 * Complete catalog of MCP tools served at /mcp.
 * Today every registered tool requires `org:admin`; adding team-admin or normal-user
 * tools later automatically opens OAuth consent and tool discovery for those principals
 * through the same unified Access layer.
 */
export const ALL_MCP_TOOLS: readonly McpToolSpec[] = [...REPORT_TOOLS, ...PEOPLE_TOOLS, ...TEAM_TOOLS, ...CONFIG_TOOLS];

const TOOLS_BY_NAME = new Map<string, McpToolSpec>(ALL_MCP_TOOLS.map((tool) => [tool.name, tool]));

/** Distinct app permission requirements present across the registered MCP tools. */
export const REGISTERED_ACCESS_REQUIREMENTS: readonly PermissionRequirement[] = [...new Set(ALL_MCP_TOOLS.map((tool) => tool.access))];

/** Looks up a registered MCP tool by its exact name. */
export function findToolByName(name: string): McpToolSpec | undefined {
	return TOOLS_BY_NAME.get(name);
}

/** Tools visible and callable for this principal given the OAuth scopes granted to the token. */
export function toolsFor(principal: Access.Principal, scopes: ReadonlySet<string>): McpToolSpec[] {
	return ALL_MCP_TOOLS.filter((tool) => isToolAllowed(tool, principal, scopes));
}

/** True when the principal currently qualifies for at least one registered MCP tool. */
export function canUseAnyMcpTool(principal: Access.Principal): boolean {
	return Access.canAny(principal, REGISTERED_ACCESS_REQUIREMENTS);
}
