import type { CallToolResult } from "@modelcontextprotocol/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type { z } from "zod";
import { scopeForMode, type PermissionRequirement, type ToolAccessMode } from "../../shared/mcp-auth.ts";
import * as Access from "../auth/Access.ts";
import type { Services } from "../runtime/layer.ts";

/** Per-request authenticated context passed into every MCP tool handler. */
export type McpCallContext = {
	readonly principal: Access.Principal;
	readonly actor: { readonly id: string; readonly email: string };
	readonly origin: string;
	readonly scopes: ReadonlySet<string>;
	readonly clientId: string;
};

/** Safe domain error returned directly to MCP callers as `isError: true`. */
export class McpToolError extends Schema.TaggedError<McpToolError>()("McpToolError", {
	message: Schema.String,
}) {}

/** Declarative definition of one MCP tool backed directly by existing server services. */
export type McpToolSpec<SchemaObj extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> = {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	/** Unified app permission requirement (checked via server/auth/Access.ts). */
	readonly access: PermissionRequirement;
	/** Read vs write — maps directly to OAuth delegation scope (mcp:read / mcp:write). */
	readonly mode: ToolAccessMode;
	readonly destructive?: boolean;
	readonly idempotent?: boolean;
	readonly inputSchema: SchemaObj;
	readonly run: (input: z.infer<SchemaObj>, ctx: McpCallContext) => Effect.Effect<unknown, unknown, Services>;
};

/** Type-safe helper preserving the exact Zod schema inference on each tool entry. */
export function defineMcpTool<SchemaObj extends z.ZodObject<z.ZodRawShape>>(spec: McpToolSpec<SchemaObj>): McpToolSpec {
	return {
		name: spec.name,
		title: spec.title,
		description: spec.description,
		access: spec.access,
		mode: spec.mode,
		destructive: spec.destructive,
		idempotent: spec.idempotent,
		inputSchema: spec.inputSchema,
		run: (input, ctx) => spec.run(spec.inputSchema.parse(input), ctx),
	};
}

/** Single intersection rule: tool is visible & callable iff live app permission AND OAuth scope allow it. */
export function isToolAllowed(tool: McpToolSpec, principal: Access.Principal, scopes: ReadonlySet<string>): boolean {
	return Access.can(principal, tool.access) && scopes.has(scopeForMode(tool.mode));
}

/** MCP tool annotations derived directly from tool metadata so clients prompt appropriately on writes. */
export function toolAnnotations(tool: McpToolSpec) {
	return {
		title: tool.title,
		readOnlyHint: tool.mode === "read",
		destructiveHint: tool.mode === "write" ? (tool.destructive ?? false) : false,
		idempotentHint: tool.mode === "read" ? true : (tool.idempotent ?? false),
		openWorldHint: false,
	};
}

/** Formats a successful JSON payload as an MCP CallToolResult. */
export function jsonResult(value: unknown): CallToolResult {
	return {
		content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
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
	"KeyRefused",
	"AnsweredAlready",
	"NoTool",
	"InvalidToolPolicy",
	"AssignmentRefused",
	"TeamNotFound",
	"TeamRefused",
	"TeamNameTaken",
	"EmailNotSent",
	"EmailNeeded",
	"InvalidSettings",
	"InvalidEmailSettings",
	"AuthRefused",
	"LogoRefused",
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
	runExit: (effect: Effect.Effect<unknown, unknown, Services>) => Promise<Exit.Exit<unknown, unknown>>,
	effect: Effect.Effect<unknown, unknown, Services>,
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
