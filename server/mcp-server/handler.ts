import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import type { Context } from "hono";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { MCP_READ_SCOPE, scopeForMode } from "../../shared/mcp-auth.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Access from "../auth/Access.ts";
import * as Auth from "../auth/Auth.ts";
import { insufficientScopeResponse } from "../auth/oauth-mcp.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import type { Services } from "../runtime/layer.ts";
import { route } from "../runtime/route.ts";
import { runtime } from "../runtime/runtime.ts";
import { buildServerInstructions, canUseAnyMcpTool, findToolByName, parseMcpFilter, toolsFor } from "./catalog.ts";
import { skillsCatalogFor } from "./skills.ts";
import {
	descriptionForTool,
	executeToolEffect,
	isToolAllowed,
	isToolEnabledForRequest,
	schemaForTool,
	toolAnnotations,
	type McpCallContext,
	type McpFeatures,
	type McpToolFilter,
	type McpToolSpec,
} from "./tool.ts";

/**
 * Stateless Streamable HTTP MCP server mounted at /mcp.
 *
 * Every request verifies:
 * 1. Trusted Host and (if present) trusted Origin header before authentication (MCP transport security)
 * 2. Valid OAuth 2.1 Bearer/DPoP access token + active grant binding (Auth.verifyMcpRequest)
 * 3. Live account role, non-banned status, feature flags, and per-person MCP rate limit
 * 4. Optional query narrowing (`?read_only=true`, `?toolsets=...`)
 * 5. Step-up 403 `insufficient_scope` challenge only for enabled, non-filtered tools allowed by role
 */
function jsonRpcError(status: 400 | 403 | 429, message: string, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

type ServerBuildInput = {
	readonly appName: string;
	readonly callContext: McpCallContext;
	readonly filter: McpToolFilter;
	readonly enabledTools: readonly McpToolSpec[];
	readonly skills: SkillCatalog;
};

function buildMcpServer({ appName, callContext, filter, enabledTools, skills }: ServerBuildInput): McpServer {
	const accessCheck = {
		principal: callContext.principal,
		scopes: callContext.scopes,
		features: callContext.features,
		filter,
	};
	const instructions = buildServerInstructions({
		appName,
		tools: enabledTools,
		filter,
		features: callContext.features,
	});
	const server = new McpServer({ name: appName, version: "1.0.0" }, { instructions, extensions: [skills] });
	const currentRuntime = runtime();
	const source: AdminEvents.EventSource = { via: "mcp", clientId: callContext.clientId };
	const runExit = (effect: Effect.Effect<unknown, unknown, Services>): Promise<Exit.Exit<unknown, unknown>> =>
		currentRuntime.runPromiseExit(Effect.provideService(effect, AdminEvents.EventSourceRef, source));

	for (const tool of enabledTools) {
		server.registerTool(
			tool.name,
			{
				title: tool.title,
				description: descriptionForTool(tool, callContext.features),
				inputSchema: schemaForTool(tool, callContext.features),
				annotations: toolAnnotations(tool),
			},
			async (args) => {
				if (!isToolAllowed(tool, accessCheck)) {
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

type ScopeCheckInput = {
	readonly toolNames: readonly string[];
	readonly principal: Access.Principal;
	readonly scopes: ReadonlySet<string>;
	readonly features: McpFeatures;
	readonly filter: McpToolFilter;
};

/** Returns required scopes if any called tool is enabled for this request and role, but missing an OAuth scope. */
function missingScopesForCalls({ toolNames, principal, scopes, features, filter }: ScopeCheckInput): string[] {
	const missing = new Set<string>();
	for (const name of toolNames) {
		const tool = findToolByName(name);
		if (!tool || !Access.can(principal, tool.access) || !isToolEnabledForRequest(tool, features, filter)) continue;
		const needed = scopeForMode(tool.mode);
		if (!scopes.has(needed)) missing.add(needed);
	}
	if (missing.size === 0) return [];
	return [...new Set<string>([MCP_READ_SCOPE, ...missing])];
}

type VerifiedTransport = { readonly ok: true; readonly origin: string; readonly ragEnabled: boolean } | { readonly ok: false; readonly response: Response };

async function verifyTransport(c: Context): Promise<VerifiedTransport> {
	const transport = await route(
		c,
		PonderConfig.PonderConfig.useSync((config) => ({
			origin: Auth.strictOriginFor(config.hosts, c.req.raw.headers, c.req.raw.url),
			trustedOrigins: Auth.trustedOrigins(config.hosts),
			ragEnabled: Option.isSome(config.rag),
		})),
	);
	if (transport.origin === null) return { ok: false, response: jsonRpcError(400, "Untrusted host.") };
	const originHeader = c.req.raw.headers.get("origin");
	if (originHeader !== null && !transport.trustedOrigins.includes(originHeader)) {
		return { ok: false, response: jsonRpcError(403, "Untrusted origin.") };
	}
	return { ok: true, origin: transport.origin, ragEnabled: transport.ragEnabled };
}

type DispatchInput = {
	readonly request: Request;
	readonly appName: string;
	readonly callContext: McpCallContext;
	readonly filter: McpToolFilter;
	readonly authInfo: { token: string; clientId: string; scopes: string[]; expiresAt?: number };
};

async function dispatchMcpRequest({ request, appName, callContext, filter, authInfo }: DispatchInput): Promise<Response> {
	const enabledTools = toolsFor({
		principal: callContext.principal,
		scopes: callContext.scopes,
		features: callContext.features,
		filter,
	});
	const skills = await skillsCatalogFor({ appName, tools: enabledTools, features: callContext.features, filter });
	const handler = createMcpHandler(() => buildMcpServer({ appName, callContext, filter, enabledTools, skills }), { legacy: "stateless" });
	return handler.fetch(request, { authInfo });
}

/** Hono handler for ALL /mcp (mounted outside /api/* so cookie CSRF does not interfere with OAuth Bearer tokens). */
export async function mcpServerHandler(c: Context): Promise<Response> {
	const transport = await verifyTransport(c);
	if (!transport.ok) return transport.response;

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
				signIn: SignInProviders.SignInProviders.use((providers) => providers.active),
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

	const parsedFilter = parseMcpFilter(c.req.raw.url);
	if (!parsedFilter.ok) return jsonRpcError(400, parsedFilter.message);

	const features: McpFeatures = {
		ragEnabled: transport.ragEnabled,
		microsoftEnabled: Option.isSome(resolved.signIn.microsoft),
	};
	const stepUpScopes = missingScopesForCalls({
		toolNames: await requestedToolCalls(c.req.raw),
		principal,
		scopes: claims.scopes,
		features,
		filter: parsedFilter.filter,
	});
	if (stepUpScopes.length > 0) {
		return insufficientScopeResponse(transport.origin, c.req.raw, stepUpScopes);
	}

	return dispatchMcpRequest({
		request: c.req.raw,
		appName: resolved.appName,
		callContext: {
			principal,
			actor: { id: principal.id, email: principal.email },
			origin: transport.origin,
			scopes: claims.scopes,
			clientId: claims.clientId,
			features,
		},
		filter: parsedFilter.filter,
		authInfo: {
			token: claims.token,
			clientId: claims.clientId,
			scopes: [...claims.scopes],
			...(claims.expiresAt !== undefined && { expiresAt: claims.expiresAt }),
		},
	});
}
