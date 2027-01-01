import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { MCP_READ_SCOPE, scopeForMode } from "../../shared/mcp-auth.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Access from "../auth/Access.ts";
import * as Auth from "../auth/Auth.ts";
import { insufficientScopeResponse } from "../auth/oauth-mcp.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import type { Services } from "../runtime/layer.ts";
import { route } from "../runtime/route.ts";
import { runtime } from "../runtime/runtime.ts";
import { canUseAnyMcpTool, findToolByName, toolsFor } from "./catalog.ts";
import { executeToolEffect, isToolAllowed, toolAnnotations, type McpCallContext } from "./tool.ts";

/**
 * Stateless Streamable HTTP MCP server mounted at /mcp.
 *
 * Every request verifies:
 * 1. Trusted Host and (if present) trusted Origin header before authentication (MCP transport security)
 * 2. Valid OAuth 2.1 Bearer/DPoP access token + active grant binding (Auth.verifyMcpRequest)
 * 3. Live account role and non-banned status via the unified Access layer (Access.resolvePrincipal)
 * 4. Per-person MCP rate limit (RateLimits.take("mcp", userId))
 * 5. Step-up 403 `insufficient_scope` challenge when calling a known tool allowed by app role but missing OAuth scope
 */
function jsonRpcError(status: 400 | 403 | 429, message: string, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

function serverInstructions(appName: string): string {
	return [
		`Administrative MCP server for ${appName}.`,
		"Tools reflect the authenticated person's live permissions intersected with the OAuth scopes granted to this connection.",
		"Chat messages, thread contents, private workspaces, and raw credentials are never exposed.",
	].join(" ");
}

function buildMcpServer(appName: string, callContext: McpCallContext): McpServer {
	const server = new McpServer({ name: appName, version: "1.0.0" }, { instructions: serverInstructions(appName) });
	const currentRuntime = runtime();
	const source: AdminEvents.EventSource = { via: "mcp", clientId: callContext.clientId };
	const runExit = (effect: Effect.Effect<unknown, unknown, Services>): Promise<Exit.Exit<unknown, unknown>> =>
		currentRuntime.runPromiseExit(Effect.provideService(effect, AdminEvents.EventSourceRef, source));

	for (const tool of toolsFor(callContext.principal, callContext.scopes)) {
		server.registerTool(
			tool.name,
			{
				title: tool.title,
				description: tool.description,
				inputSchema: tool.inputSchema,
				annotations: toolAnnotations(tool),
			},
			async (args) => {
				if (!isToolAllowed(tool, callContext.principal, callContext.scopes)) {
					return { isError: true, content: [{ type: "text", text: "You do not have permission to call this tool." }] };
				}
				return executeToolEffect(runExit, tool.run(args, callContext), tool.name);
			},
		);
	}
	return server;
}

/** Extracts tool names from a single or batched JSON-RPC `tools/call` payload for scope step-up challenges. */
async function requestedToolCalls(request: Request): Promise<string[]> {
	if (request.method !== "POST") return [];
	const body: unknown = await request
		.clone()
		.json()
		.catch(() => null);
	const items = Array.isArray(body) ? body : [body];
	const names: string[] = [];
	for (const item of items) {
		if (typeof item !== "object" || item === null) continue;
		const rpc = item as { method?: unknown; params?: unknown };
		if (rpc.method !== "tools/call" || typeof rpc.params !== "object" || rpc.params === null) continue;
		const name = (rpc.params as { name?: unknown }).name;
		if (typeof name === "string" && name.length > 0) names.push(name);
	}
	return names;
}

/** Returns required scopes if any called tool is permitted by app role but missing an OAuth scope. */
function missingScopesForCalls(toolNames: readonly string[], principal: Access.Principal, scopes: ReadonlySet<string>): string[] {
	const missing = new Set<string>();
	for (const name of toolNames) {
		const tool = findToolByName(name);
		if (!tool || !Access.can(principal, tool.access)) continue;
		const needed = scopeForMode(tool.mode);
		if (!scopes.has(needed)) missing.add(needed);
	}
	if (missing.size === 0) return [];
	const required = new Set<string>([MCP_READ_SCOPE, ...missing]);
	return [...required];
}

/** Hono handler for ALL /mcp (mounted outside /api/* so cookie CSRF does not interfere with OAuth Bearer tokens). */
export async function mcpServerHandler(c: Context): Promise<Response> {
	const transport = await route(
		c,
		PonderConfig.PonderConfig.useSync((config) => ({
			origin: Auth.strictOriginFor(config.hosts, c.req.raw.headers, c.req.raw.url),
			trustedOrigins: Auth.trustedOrigins(config.hosts),
		})),
	);
	if (transport.origin === null) return jsonRpcError(400, "Untrusted host.");
	const originHeader = c.req.raw.headers.get("origin");
	if (originHeader !== null && !transport.trustedOrigins.includes(originHeader)) {
		return jsonRpcError(403, "Untrusted origin.");
	}

	const verified = await route(
		c,
		Auth.Auth.use((auth) => auth.verifyMcpRequest(c.req.raw, [MCP_READ_SCOPE])),
	);
	if (!verified.ok) return verified.response;

	const { claims } = verified;
	const resolved = await route(
		c,
		Effect.all(
			{
				principal: Access.resolvePrincipal(claims.userId),
				wait: RateLimits.RateLimits.use((limits) => limits.take("mcp", claims.userId)),
				appName: Branding.Branding.use((branding) => branding.appName),
			},
			{ concurrency: "unbounded" },
		),
	);

	if (Option.isNone(resolved.principal) || resolved.principal.value.banned) {
		return jsonRpcError(403, "This account is not active.");
	}
	const principal = resolved.principal.value;
	if (!canUseAnyMcpTool(principal)) {
		return jsonRpcError(403, "Your account does not currently have access to MCP tools.");
	}
	if (resolved.wait > 0) {
		return jsonRpcError(429, `Too many requests. Try again in ${resolved.wait}s.`, { "Retry-After": String(resolved.wait) });
	}

	const stepUpScopes = missingScopesForCalls(await requestedToolCalls(c.req.raw), principal, claims.scopes);
	if (stepUpScopes.length > 0) {
		return insufficientScopeResponse(transport.origin, c.req.raw, stepUpScopes);
	}

	const callContext: McpCallContext = {
		principal,
		actor: { id: principal.id, email: principal.email },
		origin: transport.origin,
		scopes: claims.scopes,
		clientId: claims.clientId,
	};

	const handler = createMcpHandler(() => buildMcpServer(resolved.appName, callContext), { legacy: "stateless" });
	return handler.fetch(c.req.raw, {
		authInfo: {
			token: claims.token,
			clientId: claims.clientId,
			scopes: [...claims.scopes],
			...(claims.expiresAt !== undefined && { expiresAt: claims.expiresAt }),
		},
	});
}
