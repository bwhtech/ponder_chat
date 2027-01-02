import { createMcpHandler, McpServer as SdkMcpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import { MCP_READ_SCOPE, MCP_TOOLSETS, scopeForMode, type McpToolset, type PermissionRequirement } from "../../shared/mcp-auth.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Access from "../auth/Access.ts";
import * as Auth from "../auth/Auth.ts";
import { insufficientScopeResponse } from "../auth/oauth-mcp.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import type * as Accounts from "../people/Accounts.ts";
import type * as Teams from "../teams/Teams.ts";
import { makeSkillsCatalogCache } from "./skills.ts";
import {
	descriptionForTool,
	executeToolEffect,
	isToolAllowed,
	isToolEnabledForRequest,
	schemaForTool,
	toolAnnotations,
	type McpCallContext,
	type McpFeatures,
	type McpToolDeps,
	type McpToolFilter,
	type McpToolSpec,
	type ToolsetDef,
} from "./tool.ts";
import { CONFIG_TOOLSET } from "./tools-config.ts";
import { PEOPLE_TOOLSET } from "./tools-people.ts";
import { REPORTS_TOOLSET } from "./tools-reports.ts";
import { SKILLS_TOOLSET } from "./tools-skills.ts";
import { TEAMS_TOOLSET } from "./tools-teams.ts";

/**
 * Deep MCP Server module (`server/mcp-server/McpServer.ts`).
 *
 * Single external seam with 2 entry points (`handle`, `canAccess`) hiding:
 * - pre-auth Host/Origin security, OAuth 2.1 Bearer/DPoP verification, live Access + ban check, rate limiting
 * - `?read_only` / `?toolsets` narrowing, RAG & Microsoft SSO feature gating, scoped 403 step-up challenges
 * - all 24 org-admin tools across 5 co-located toolsets, strict Zod validation, compact 32 KB responses
 * - dynamic `initialize.instructions` and per-instance SEP-2640 `platform-admin` MCP skill catalog
 * - fiber-local `AdminEvents.EventSourceRef` (`via: "mcp"`, `clientId`) audit stamping
 */

export const ALL_TOOLSETS: readonly ToolsetDef[] = [REPORTS_TOOLSET, PEOPLE_TOOLSET, TEAMS_TOOLSET, CONFIG_TOOLSET, SKILLS_TOOLSET];
export const ALL_MCP_TOOLS: readonly McpToolSpec[] = ALL_TOOLSETS.flatMap((toolset) => toolset.tools);

const TOOLS_BY_NAME = new Map<string, McpToolSpec>(ALL_MCP_TOOLS.map((tool) => [tool.name, tool]));
const VALID_TOOLSETS = new Set<string>(MCP_TOOLSETS);
const REGISTERED_ACCESS_REQUIREMENTS: readonly PermissionRequirement[] = [...new Set(ALL_MCP_TOOLS.map((tool) => tool.access))];

/** Narrow dependency set required to build the live MCP Server adapter (11 modules; zero PgClient/Settings/Models/Services). */
export type McpServerDeps = McpToolDeps | PonderConfig.PonderConfig | Auth.Auth | Accounts.Accounts | RateLimits.RateLimits | SignInProviders.SignInProviders;

/** Caller-scoped MCP capabilities advertised to the web UI via `/api/me`. */
export type McpCapabilities = {
	readonly enabled: boolean;
	readonly toolsets: McpToolset[];
	readonly toolCount: number;
};

export class McpServer extends Context.Service<
	McpServer,
	{
		/** Serves one stateless Streamable HTTP `/mcp` request end-to-end. */
		readonly handle: (request: Request) => Effect.Effect<Response, SqlError>;
		/** True when `principal` currently qualifies for at least one registered MCP tool. */
		readonly canAccess: (principal: Access.Principal) => boolean;
		/** Enabled toolsets and tool count available to `principal` under current server features. */
		readonly capabilities: (principal: Access.Principal) => McpCapabilities;
	}
>()("ponder/mcp-server/McpServer") {}

function jsonRpcError(status: 400 | 403 | 429, message: string, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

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

type ParsedMcpFilter = { readonly ok: true; readonly filter: McpToolFilter } | { readonly ok: false; readonly message: string };

function parseMcpFilter(url: string): ParsedMcpFilter {
	const searchParams = new URL(url).searchParams;
	const readOnly = parseReadOnlyParam(searchParams.get("read_only"));
	if (!readOnly.ok) return readOnly;
	const toolsets = parseToolsetsParam(searchParams.getAll("toolsets"));
	if (!toolsets.ok) return toolsets;
	return { ok: true, filter: { readOnly: readOnly.value, toolsets: toolsets.value } };
}

function buildInstructions(appName: string, tools: readonly McpToolSpec[], filter: McpToolFilter, features: McpFeatures): string {
	const hasWrites = tools.some((tool) => tool.mode === "write");
	const summaries = ALL_TOOLSETS.flatMap((toolset) => {
		const matching = tools.filter((tool) => tool.toolset === toolset.id);
		if (matching.length === 0) return [];
		return [
			toolset.summarize({
				names: new Set(matching.map((tool) => tool.name)),
				hasWrites: matching.some((tool) => tool.mode === "write"),
				features,
			}),
		];
	});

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

function missingScopesForCalls({ toolNames, principal, scopes, features, filter }: ScopeCheckInput): string[] {
	const missing = new Set<string>();
	for (const name of toolNames) {
		const tool = TOOLS_BY_NAME.get(name);
		if (!tool || !Access.can(principal, tool.access) || !isToolEnabledForRequest(tool, features, filter)) continue;
		const needed = scopeForMode(tool.mode);
		if (!scopes.has(needed)) missing.add(needed);
	}
	if (missing.size === 0) return [];
	return [...new Set<string>([MCP_READ_SCOPE, ...missing])];
}

function verifyTransport(config: PonderConfig.PonderConfig["Service"], request: Request) {
	const origin = Auth.strictOriginFor(config.hosts, request.headers, request.url);
	if (origin === null) return { ok: false as const, response: jsonRpcError(400, "Untrusted host.") };
	const originHeader = request.headers.get("origin");
	if (originHeader !== null && !Auth.trustedOrigins(config.hosts).includes(originHeader)) {
		return { ok: false as const, response: jsonRpcError(403, "Untrusted origin.") };
	}
	return { ok: true as const, origin, ragEnabled: Option.isSome(config.rag) };
}

type SdkServerBuildInput = {
	readonly appName: string;
	readonly callContext: McpCallContext;
	readonly filter: McpToolFilter;
	readonly enabledTools: readonly McpToolSpec[];
	readonly skills: SkillCatalog;
	readonly toolContext: Context.Context<McpToolDeps>;
};

function buildSdkServer({ appName, callContext, filter, enabledTools, skills, toolContext }: SdkServerBuildInput): SdkMcpServer {
	const instructions = buildInstructions(appName, enabledTools, filter, callContext.features);
	const server = new SdkMcpServer({ name: appName, version: "1.0.0" }, { instructions, extensions: [skills] });
	const source: AdminEvents.EventSource = { via: "mcp", clientId: callContext.clientId };
	const runWithContext = Effect.runPromiseExitWith(toolContext);
	const runExit = (effect: Effect.Effect<unknown, unknown, McpToolDeps>) => runWithContext(Effect.provideService(effect, AdminEvents.EventSourceRef, source));

	for (const tool of enabledTools) {
		server.registerTool(
			tool.name,
			{
				title: tool.title,
				description: descriptionForTool(tool, callContext.features),
				inputSchema: schemaForTool(tool, callContext.features),
				annotations: toolAnnotations(tool),
			},
			async (args) => executeToolEffect(runExit, tool.run(args, callContext), tool.name),
		);
	}
	return server;
}

function capabilitiesFor(principal: Access.Principal, ragEnabled: boolean): McpCapabilities {
	const features: McpFeatures = { ragEnabled, microsoftEnabled: false };
	const filter: McpToolFilter = { readOnly: false, toolsets: null };
	const available = ALL_MCP_TOOLS.filter((tool) => Access.can(principal, tool.access) && isToolEnabledForRequest(tool, features, filter));
	const toolsetSet = new Set(available.map((tool) => tool.toolset));
	const toolsets = ALL_TOOLSETS.map((toolset) => toolset.id).filter((id) => toolsetSet.has(id));
	return { enabled: available.length > 0, toolsets, toolCount: available.length };
}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	const auth = yield* Auth.Auth;
	const rateLimits = yield* RateLimits.RateLimits;
	const branding = yield* Branding.Branding;
	const signInProviders = yield* SignInProviders.SignInProviders;
	const accessContext = yield* Effect.context<Accounts.Accounts | Teams.Teams>();
	const toolContext = yield* Effect.context<McpToolDeps>();
	const skillsCatalogFor = makeSkillsCatalogCache(ALL_TOOLSETS);

	const ragEnabled = Option.isSome(config.rag);
	const canAccess = (principal: Access.Principal): boolean => Access.canAny(principal, REGISTERED_ACCESS_REQUIREMENTS);
	const capabilities = (principal: Access.Principal): McpCapabilities => capabilitiesFor(principal, ragEnabled);

	const handle = Effect.fn("McpServer.handle")(function* (request: Request): Effect.fn.Return<Response, SqlError> {
		const transport = verifyTransport(config, request);
		if (!transport.ok) return transport.response;

		const verified = yield* auth.verifyMcpRequest(request, [MCP_READ_SCOPE]);
		if (!verified.ok) return verified.response;

		const { claims } = verified;
		const resolved = yield* Effect.all(
			{
				principal: Access.resolvePrincipal(claims.userId).pipe(Effect.provideContext(accessContext)),
				wait: rateLimits.take("mcp", claims.userId),
				appName: branding.appName,
				signIn: signInProviders.active,
			},
			{ concurrency: "unbounded" },
		);

		if (Option.isNone(resolved.principal) || resolved.principal.value.banned) {
			return jsonRpcError(403, "This account is not active.");
		}
		const principal = resolved.principal.value;
		if (!canAccess(principal)) return jsonRpcError(403, "Your account does not currently have access to MCP tools.");
		if (resolved.wait > 0) {
			return jsonRpcError(429, `Too many requests. Try again in ${resolved.wait}s.`, { "Retry-After": String(resolved.wait) });
		}

		const parsedFilter = parseMcpFilter(request.url);
		if (!parsedFilter.ok) return jsonRpcError(400, parsedFilter.message);

		const features: McpFeatures = {
			ragEnabled: transport.ragEnabled,
			microsoftEnabled: Option.isSome(resolved.signIn.microsoft),
		};
		const toolNames = yield* Effect.promise(() => requestedToolCalls(request));
		const stepUpScopes = missingScopesForCalls({ toolNames, principal, scopes: claims.scopes, features, filter: parsedFilter.filter });
		if (stepUpScopes.length > 0) return insufficientScopeResponse(transport.origin, request, stepUpScopes);

		const callContext: McpCallContext = {
			principal,
			actor: { id: principal.id, email: principal.email },
			origin: transport.origin,
			scopes: claims.scopes,
			clientId: claims.clientId,
			features,
		};
		const enabledTools = ALL_MCP_TOOLS.filter((tool) => isToolAllowed(tool, { principal, scopes: claims.scopes, features, filter: parsedFilter.filter }));
		const skills = yield* Effect.promise(() => skillsCatalogFor({ appName: resolved.appName, tools: enabledTools, features, filter: parsedFilter.filter }));
		const handler = createMcpHandler(() => buildSdkServer({ appName: resolved.appName, callContext, filter: parsedFilter.filter, enabledTools, skills, toolContext }), {
			legacy: "stateless",
		});
		return yield* Effect.promise(() =>
			handler.fetch(request, {
				authInfo: {
					token: claims.token,
					clientId: claims.clientId,
					scopes: [...claims.scopes],
					...(claims.expiresAt !== undefined && { expiresAt: claims.expiresAt }),
				},
			}),
		);
	});

	return McpServer.of({ handle, canAccess, capabilities });
});

/** Production adapter wiring all 24 MCP tools and the SEP-2640 `platform-admin` skill. */
export const layer: Layer.Layer<McpServer, never, McpServerDeps> = Layer.effect(McpServer, make);
