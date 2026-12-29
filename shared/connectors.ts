/**
 * Connectors as the server sends them to the page (server/mcp/connectors.ts,
 * web/connectors/api.ts). Never the credentials: header names, not values.
 */
export type Transport = "http" | "sse";
export type AuthKind = "none" | "headers" | "oauth";
export type ConnectorStatus = "connected" | "needs_sign_in" | "error";
/** Scope of a shared connector template: a single workspace today, or the whole organization. */
export type SharedConnectorScope = "workspace" | "org";
/** A member's state for a shared connector template: not connected yet, or their connection's status. */
export type SharedConnectorStatus = "not_connected" | ConnectorStatus;
export type WorkspaceConnectorStatus = SharedConnectorStatus;
/** What Ponder does when the model calls a tool: call it, ask the person first, or leave it out. */
export type Rule = "allow" | "ask" | "off";

/**
 * The tools the model reaches connector tools and skills with (server/workflow/connectors.ts).
 * A call's input is { tool, input }, where tool is a ConnectorTool's modelName.
 */
export const CONNECTOR_SEARCH = "connector_search";
export const CONNECTOR_CALL = "connector_call";
export const CONNECTOR_SKILL = "connector_skill";

export type ConnectorSkill = {
	name: string;
	description: string;
	uri: string;
	/** Supporting file paths relative to the skill root (excluding SKILL.md). */
	files: string[];
	/** Its id in the model's catalog, such as sketch/design. */
	modelName: string;
};

export type ConnectorTool = {
	name: string;
	title: string | null;
	description: string | null;
	readOnly: boolean;
	rule: Rule;
	/** Its name in the model's catalog, such as linear__create_issue. */
	modelName: string;
};

export type ConnectorView = {
	id: string;
	name: string;
	url: string;
	host: string;
	transport: Transport;
	auth: AuthKind;
	status: ConnectorStatus;
	enabled: boolean;
	headerNames: string[];
	oauthClientId: string | null;
	serverName: string | null;
	lastError: string | null;
	toolsCheckedAt: string | null;
	lastUsedAt: string | null;
	/** The server's icon as a data URL, fetched once by the server. Null: the letter shows. */
	icon: string | null;
	createdAt: string;
	tools: ConnectorTool[];
	skills: ConnectorSkill[];
};

/**
 * A shared MCP server template (workspace- or org-scoped), combined with the signed-in
 * member's own connection state. Never carries credentials: only header names and the
 * optional pre-registered OAuth client ID.
 */
export type SharedConnectorView = {
	id: string;
	scope: SharedConnectorScope;
	/** Workspace id when scope === "workspace"; null when scope === "org". */
	workspaceId: string | null;
	name: string;
	url: string;
	host: string;
	transport: Transport;
	auth: AuthKind;
	/** Header names each member supplies (auth === "headers"), or shared header names admins configured. */
	headerNames: string[];
	/** Pre-registered OAuth client ID configured by admins/editors, or null for dynamic registration. */
	oauthClientId: string | null;
	serverName: string | null;
	icon: string | null;
	createdAt: string;
	status: SharedConnectorStatus;
	/** This member's mcp_connections.id once authenticated (or materialized), else null. */
	connectionId: string | null;
	enabled: boolean;
	lastError: string | null;
	toolsCheckedAt: string | null;
	lastUsedAt: string | null;
	tools: ConnectorTool[];
};

export type WorkspaceConnectorView = SharedConnectorView;

/**
 * What the OAuth callback page tells the page that opened the sign-in. `state` is the
 * sign-in's OAuth state, so the page that waits can tell its sign-in from another. It is
 * spent by then, and the message stays on Ponder's origin.
 */
export type SignInMessage = {
	type: "ponder:connector-sign-in";
	ok: boolean;
	id?: string;
	error?: string;
	state?: string;
	/** Present when the OAuth sign-in was for a shared connector template. */
	scope?: SharedConnectorScope;
	sharedConnectorId?: string;
	/** Present when scope === "workspace". */
	workspaceId?: string;
};
