/**
 * Shared constants, OAuth scopes, and permission types for the app's MCP server.
 * Runtime-agnostic: imported by both server/ and web/ (scripts/check-architecture.ts).
 */

/** Canonical path of the app's Streamable HTTP MCP server. */
export const MCP_PATH = "/mcp";

/** Page where users review and approve an external agent's OAuth 2.1 access request. */
export const CONSENT_PATH = "/consent";

/** OAuth 2.1 delegation scopes for MCP access. App permissions remain the single source of truth. */
export const MCP_READ_SCOPE = "mcp:read";
export const MCP_WRITE_SCOPE = "mcp:write";

/** Scopes advertised in RFC 9728 Protected Resource Metadata (resource-specific only). */
export const MCP_RESOURCE_SCOPES = [MCP_READ_SCOPE, MCP_WRITE_SCOPE] as const;

/** All scopes supported by the OAuth 2.1 authorization server. */
export const MCP_OAUTH_SCOPES = ["openid", "profile", "email", "offline_access", MCP_READ_SCOPE, MCP_WRITE_SCOPE] as const;

/** Toolset names accepted by `?toolsets=...` opt-in narrowing on `/mcp`. */
export const MCP_TOOLSETS = ["reports", "people", "teams", "config", "skills"] as const;

export type McpResourceScope = (typeof MCP_RESOURCE_SCOPES)[number];
export type McpOAuthScope = (typeof MCP_OAUTH_SCOPES)[number];
export type McpToolset = (typeof MCP_TOOLSETS)[number];

/**
 * Coarse app permission requirements shared between HTTP routes and MCP tools.
 * Domain services (Teams, Workspaces, Threads, etc.) enforce fine-grained object access.
 */
export type PermissionRequirement = "org:admin" | "teams:admin" | "user";

/** Whether a tool only reads data or mutates state. Maps directly to OAuth delegation scopes. */
export type ToolAccessMode = "read" | "write";

/** Maps a tool access mode to the OAuth scope required to delegate it. */
export function scopeForMode(mode: ToolAccessMode): McpResourceScope {
	return mode === "write" ? MCP_WRITE_SCOPE : MCP_READ_SCOPE;
}

/** Human-readable copy for each OAuth scope shown on the consent screen and Connected Apps list. */
export type ScopeDescription = {
	readonly scope: string;
	readonly title: string;
	readonly description: string;
	readonly optional: boolean;
};

/** Describes a scope for the user, tailored to their live app role and white-label app name. */
export function describeScope(scope: string, appName: string, isOrgAdmin: boolean): ScopeDescription {
	switch (scope) {
		case MCP_READ_SCOPE:
			return {
				scope,
				title: "Read access",
				description: isOrgAdmin
					? `View ${appName} usage reports, people, invites, credit requests, teams, skills, tools, settings, and organisation workspaces.`
					: `View ${appName} data your account has permission to access.`,
				optional: false,
			};
		case MCP_WRITE_SCOPE:
			return {
				scope,
				title: "Write access",
				description: isOrgAdmin
					? `Make changes as an org admin: invite people, change roles, ban or sign out users, manage credits and requests, and update teams, skills, tools, and organisation settings.`
					: `Make changes in ${appName} that your account has permission to make.`,
				optional: true,
			};
		case "offline_access":
			return {
				scope,
				title: "Stay connected",
				description: "Refresh access in the background until you disconnect this app.",
				optional: false,
			};
		case "openid":
			return {
				scope,
				title: "Verify your identity",
				description: `Confirm your signed-in ${appName} account identity with this app.`,
				optional: false,
			};
		case "profile":
			return {
				scope,
				title: "View your profile",
				description: `Share your ${appName} display name with this app.`,
				optional: false,
			};
		case "email":
			return {
				scope,
				title: "View your email address",
				description: `Share your ${appName} email address with this app.`,
				optional: false,
			};
		default:
			return {
				scope,
				title: scope,
				description: `Grant the "${scope}" permission.`,
				optional: true,
			};
	}
}

/** Returns only the resource/delegation scopes users care about displaying in summaries. */
export function visibleScopes(scopes: readonly string[]): string[] {
	const hidden = new Set(["openid", "profile", "email"]);
	const filtered = scopes.filter((scope) => !hidden.has(scope));
	return filtered.length > 0 ? filtered : [...scopes];
}
