import type { CallToolResult } from "@modelcontextprotocol/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type { z } from "zod";
import { scopeForMode, type McpToolset, type PermissionRequirement, type ToolAccessMode } from "../../shared/mcp-auth.ts";
import type * as AdminActions from "../admin/AdminActions.ts";
import type * as AdminReports from "../admin/AdminReports.ts";
import * as Access from "../auth/Access.ts";
import type * as Branding from "../branding/Branding.ts";
import type * as Skills from "../skills.ts";
import type * as Teams from "../teams/Teams.ts";
import type * as AdminWorkspaces from "../workspaces/admin.ts";
import { serializeToolOutput } from "./payload.ts";

/** Narrow domain module union required by MCP tool implementations (zero PgClient, Settings, Models, or Services). */
export type McpToolDeps = AdminActions.AdminActions | AdminReports.AdminReports | AdminWorkspaces.AdminWorkspaces | Teams.Teams | Skills.Skills | Branding.Branding;

/** Runtime feature availability used to hide or narrow tools for disabled capabilities. */
export type McpFeatures = {
	readonly ragEnabled: boolean;
	readonly microsoftEnabled: boolean;
};

/** Optional per-request narrowing supplied via `/mcp?read_only=true&toolsets=...`. */
export type McpToolFilter = {
	readonly readOnly: boolean;
	readonly toolsets: ReadonlySet<McpToolset> | null;
};

/** Default feature flags when every optional capability is enabled. */
export const ALL_MCP_FEATURES: McpFeatures = {
	ragEnabled: true,
	microsoftEnabled: true,
};

/** Default unfiltered request scope. */
export const EMPTY_MCP_FILTER: McpToolFilter = {
	readOnly: false,
	toolsets: null,
};

/** Per-request authenticated context passed into every MCP tool handler. */
export type McpCallContext = {
	readonly principal: Access.Principal;
	readonly actor: { readonly id: string; readonly email: string };
	readonly origin: string;
	readonly scopes: ReadonlySet<string>;
	readonly clientId: string;
	readonly features: McpFeatures;
};

/** Safe domain error returned directly to MCP callers as `isError: true`. */
export class McpToolError extends Schema.TaggedError<McpToolError>()("McpToolError", {
	message: Schema.String,
}) {}

/** Declarative definition of one MCP tool backed directly by narrow domain modules. */
export type McpToolSpec<SchemaObj extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> = {
	readonly name: string;
	readonly toolset: McpToolset;
	readonly title: string;
	readonly description: string;
	/** Unified app permission requirement (checked via server/auth/Access.ts). */
	readonly access: PermissionRequirement;
	/** Read vs write — maps directly to OAuth delegation scope (mcp:read / mcp:write). */
	readonly mode: ToolAccessMode;
	readonly destructive?: boolean;
	readonly idempotent?: boolean;
	readonly openWorld?: boolean;
	/** Optional runtime feature gate; hidden from tools/list and calls when false. */
	readonly enabled?: (features: McpFeatures) => boolean;
	/** Optional dynamic schema/description narrowing for partially enabled features. */
	readonly resolveSchema?: (features: McpFeatures) => z.ZodObject<z.ZodRawShape>;
	readonly resolveDescription?: (features: McpFeatures) => string;
	readonly inputSchema: SchemaObj;
	readonly run: (input: z.infer<SchemaObj>, ctx: McpCallContext) => Effect.Effect<unknown, unknown, McpToolDeps>;
};

/** Context passed to each toolset's co-located instruction and SEP-2640 skill metadata builders. */
export type ToolsetRenderContext = {
	readonly names: ReadonlySet<string>;
	readonly hasWrites: boolean;
	readonly features: McpFeatures;
};

/** Co-located toolset definition owning its tools, instruction summary, and SEP-2640 skill guidance. */
export type ToolsetDef = {
	readonly id: McpToolset;
	readonly tools: readonly McpToolSpec[];
	readonly summarize: (ctx: ToolsetRenderContext) => string;
	readonly quickMapLines: (ctx: ToolsetRenderContext) => readonly string[];
	readonly workflowSection: (ctx: ToolsetRenderContext) => readonly string[];
};

/** Type-safe helper preserving exact Zod schema inference on each tool entry. */
export function defineMcpTool<SchemaObj extends z.ZodObject<z.ZodRawShape>>(spec: McpToolSpec<SchemaObj>): McpToolSpec {
	return {
		name: spec.name,
		toolset: spec.toolset,
		title: spec.title,
		description: spec.description,
		access: spec.access,
		mode: spec.mode,
		destructive: spec.destructive,
		idempotent: spec.idempotent,
		openWorld: spec.openWorld,
		enabled: spec.enabled,
		resolveSchema: spec.resolveSchema,
		resolveDescription: spec.resolveDescription,
		inputSchema: spec.inputSchema,
		run: (input, ctx) => {
			const schema = spec.resolveSchema ? spec.resolveSchema(ctx.features) : spec.inputSchema;
			const parsed = schema.safeParse(input);
			if (!parsed.success) {
				const reason = parsed.error.issues.map((issue) => issue.message).join("; ");
				return Effect.fail(new McpToolError({ message: reason !== "" ? reason : "Invalid tool arguments." }));
			}
			return spec.run(parsed.data as z.infer<SchemaObj>, ctx);
		},
	};
}

/** Returns the effective strict Zod input schema for this request's enabled features. */
export function schemaForTool(tool: McpToolSpec, features: McpFeatures): z.ZodObject<z.ZodRawShape> {
	return tool.resolveSchema ? tool.resolveSchema(features) : tool.inputSchema;
}

/** Returns the effective concise description for this request's enabled features. */
export function descriptionForTool(tool: McpToolSpec, features: McpFeatures): string {
	return tool.resolveDescription ? tool.resolveDescription(features) : tool.description;
}

/** True when a tool passes feature gates and caller-requested query narrowing (ignoring OAuth scopes). */
export function isToolEnabledForRequest(tool: McpToolSpec, features: McpFeatures, filter: McpToolFilter): boolean {
	if (tool.enabled !== undefined && !tool.enabled(features)) return false;
	if (filter.readOnly && tool.mode === "write") return false;
	if (filter.toolsets !== null && !filter.toolsets.has(tool.toolset)) return false;
	return true;
}

/** Caller capabilities evaluated when deciding tool visibility and execution. */
export type McpAccessCheck = {
	readonly principal: Access.Principal;
	readonly scopes: ReadonlySet<string>;
	readonly features?: McpFeatures;
	readonly filter?: McpToolFilter;
};

/** Single intersection rule: visible & callable iff role, OAuth scope, feature flags, and query filter allow it. */
export function isToolAllowed(tool: McpToolSpec, check: McpAccessCheck): boolean {
	const features = check.features ?? ALL_MCP_FEATURES;
	const filter = check.filter ?? EMPTY_MCP_FILTER;
	return Access.can(check.principal, tool.access) && check.scopes.has(scopeForMode(tool.mode)) && isToolEnabledForRequest(tool, features, filter);
}

/** MCP tool annotations derived directly from tool metadata. */
export function toolAnnotations(tool: McpToolSpec) {
	return {
		title: tool.title,
		readOnlyHint: tool.mode === "read",
		destructiveHint: tool.mode === "write" ? (tool.destructive ?? false) : false,
		idempotentHint: tool.mode === "read" ? true : (tool.idempotent ?? false),
		openWorldHint: tool.openWorld ?? false,
	};
}

/** Formats a successful JSON payload as a compact, size-capped MCP CallToolResult. */
export function jsonResult(value: unknown): CallToolResult {
	return {
		content: [{ type: "text", text: serializeToolOutput(value) }],
	};
}

/** Formats a safe user-facing error message as an MCP CallToolResult with isError: true. */
export function errorResult(message: string): CallToolResult {
	return {
		isError: true,
		content: [{ type: "text", text: message }],
	};
}

/** Known domain failure tags whose messages are safe to return directly to MCP clients. */
const SAFE_ERROR_TAGS = new Set([
	"McpToolError",
	"NoOne",
	"LastAdmin",
	"SignedInAlready",
	"NoPrivateEndpoint",
	"AnsweredAlready",
	"NoTool",
	"InvalidToolPolicy",
	"AssignmentRefused",
	"TeamNotFound",
	"TeamRefused",
	"TeamNameTaken",
	"EmailNotSent",
	"AuthRefused",
]);

function isSafeDomainError(error: unknown): boolean {
	return typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string" && SAFE_ERROR_TAGS.has(error._tag);
}

/** Extracts a safe message from a typed Effect failure, hiding unexpected internal errors. */
export function formatToolFailure(error: unknown): string {
	if (isSafeDomainError(error) && typeof error === "object" && error !== null) {
		if ("message" in error && typeof error.message === "string" && error.message.length > 0) return error.message;
		if ("reason" in error && typeof error.reason === "string" && error.reason.length > 0) return error.reason;
	}
	return "The operation failed. Check the parameters and try again.";
}

/** Runs an Effect tool implementation and turns its Exit into a clean MCP CallToolResult, logging unexpected failures. */
export async function executeToolEffect(
	runExit: (effect: Effect.Effect<unknown, unknown, McpToolDeps>) => Promise<Exit.Exit<unknown, unknown>>,
	effect: Effect.Effect<unknown, unknown, McpToolDeps>,
	toolName?: string,
): Promise<CallToolResult> {
	const exit = await runExit(effect);
	if (Exit.isSuccess(exit)) return jsonResult(exit.value);
	const squashed = Cause.squash(exit.cause);
	if (!isSafeDomainError(squashed)) {
		await runExit(Effect.logError(`mcp-tool${toolName !== undefined ? ` (${toolName})` : ""}: unexpected failure:`, Cause.pretty(exit.cause))).catch(() => undefined);
	}
	return errorResult(formatToolFailure(squashed));
}
