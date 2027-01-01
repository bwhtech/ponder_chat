import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { createResourceServerChallenge, metadataResponse } from "@better-auth/oauth-provider";
import { getLocalJwksSource } from "@better-auth/oauth-provider/internal";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { createDpopReplayStore, createInsufficientScopeError, DPOP_SIGNING_ALGORITHMS, requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import { jwt } from "better-auth/plugins/jwt";
import type { AuthContext } from "@better-auth/core";
import { CONSENT_PATH, MCP_OAUTH_SCOPES, MCP_PATH, MCP_READ_SCOPE, MCP_RESOURCE_SCOPES, MCP_WRITE_SCOPE } from "../../shared/mcp-auth.ts";
import { isLocalHost } from "../hosts.ts";
import { findActiveConsent, type McpAuthContext, type McpAuthInstance, type MinimalAdapter, type StoredConsent } from "./oauth-consents.ts";
import { getVerifiedGrantId, ponderOAuthGrantPlugin } from "./oauth-grant-binding.ts";
import type { VerifyMcpResult } from "./oauth-types.ts";

export { inspectOAuthQuery, listUserConsents, revokeAllUserOAuthTokens, revokeUserConsent, type McpAuthInstance } from "./oauth-consents.ts";
export type { InspectedOAuthQuery, OAuthConsentSummary, VerifiedMcpToken, VerifyMcpResult } from "./oauth-types.ts";

/**
 * Unused Better Auth OAuth management/mutation routes disabled at the auth router so
 * consent changes and app disconnection always pass through our audited /api/oauth/* routes.
 */
export const DISABLED_OAUTH_PATHS = [
	"/oauth2/create-client",
	"/oauth2/get-client",
	"/oauth2/get-clients",
	"/oauth2/update-client",
	"/oauth2/delete-client",
	"/oauth2/client/rotate-secret",
	"/oauth2/get-consent",
	"/oauth2/get-consents",
	"/oauth2/update-consent",
	"/oauth2/delete-consent",
	"/oauth2/continue",
	"/oauth2/public-client",
	"/oauth2/public-client-prelogin",
	"/oauth2/introspect",
] as const;

const ACCESS_TOKEN_TYPE = "at+jwt";

type StoredSession = { id: string; expiresAt?: Date | string };
type StoredUser = { id: string; banned?: boolean | null; banExpires?: Date | string | null };

/** Canonical MCP resource URLs for every configured host in PONDER_HOSTS. */
export function mcpResourcesFor(hosts: ReadonlyArray<string>): string[] {
	const urls = hosts.map((host) => `${isLocalHost(host) ? "http" : "https"}://${host}${MCP_PATH}`);
	return [...new Set(urls)];
}

/** True when the requested resource list includes only valid configured MCP resource URLs. */
export function hasValidMcpResource(resources: ReadonlyArray<string>, allowedResources: ReadonlyArray<string>): boolean {
	if (resources.length === 0) return false;
	const allowed = new Set(allowedResources);
	return resources.every((resource) => allowed.has(resource));
}

function isUserBanned(user: StoredUser | null | undefined): boolean {
	if (!user || user.banned !== true) return false;
	if (user.banExpires === null || user.banExpires === undefined) return true;
	const expiresMs = user.banExpires instanceof Date ? user.banExpires.getTime() : Date.parse(String(user.banExpires));
	return !Number.isFinite(expiresMs) || expiresMs > Date.now();
}

/**
 * OAuth provider extension binding every minted JWT access token to the active `oauthConsent.id`
 * generation (and browser session ID when `offline_access` is absent). Enforces active consent
 * and non-banned account status at BOTH authorization_code exchange and refresh_token rotation.
 */
async function resolveGrantConsent(ctx: { path?: string; context: { adapter: MinimalAdapter } }, userId: string, clientId: string): Promise<StoredConsent> {
	// Always bind strictly to the exact grant_id verified in before (/oauth2/token or /oauth2/userinfo), with zero user/client fallback.
	const isTokenEndpoint = ctx.path === "/oauth2/token";
	const errorStatus = isTokenEndpoint ? "BAD_REQUEST" : "UNAUTHORIZED";
	const errorCode = isTokenEndpoint ? "invalid_grant" : "invalid_token";
	const boundGrantId = getVerifiedGrantId(ctx.context);
	if (boundGrantId === undefined) {
		throw new APIError(errorStatus, { error: errorCode, error_description: "Authorization grant is no longer valid." });
	}
	const consent = await ctx.context.adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "id", value: boundGrantId }],
	});
	if (!consent || consent.userId !== userId || consent.clientId !== clientId) {
		throw new APIError(errorStatus, { error: errorCode, error_description: "Authorization has been revoked." });
	}
	return consent;
}

const grantBindingExtension = {
	id: "ponder-grant-binding",
	claims: {
		accessToken: async ({
			ctx,
			user,
			client,
		}: {
			ctx: { path?: string; context: { adapter: MinimalAdapter } };
			user?: { id?: string } | null;
			client?: { clientId?: string } | null;
		}): Promise<Record<string, unknown>> => {
			const userId = user?.id ?? "";
			const clientId = client?.clientId ?? "";
			if (userId === "" || clientId === "") return {};
			const storedUser = await ctx.context.adapter.findOne<StoredUser>({
				model: "user",
				where: [{ field: "id", value: userId }],
			});
			if (isUserBanned(storedUser)) {
				throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "This account is not active." });
			}
			const consent = await resolveGrantConsent(ctx, userId, clientId);
			return { grant_id: consent.id };
		},
	},
};

/** Better Auth plugins enabling OAuth 2.1, JWKS, MCP resource metadata, CIMD, and grant-generation binding. */
export function mcpAuthPlugins(hosts: ReadonlyArray<string>): [BetterAuthPlugin, BetterAuthPlugin, BetterAuthPlugin, BetterAuthPlugin] {
	const resources = mcpResourcesFor(hosts);
	const primary = resources[0] ?? `http://localhost:3500${MCP_PATH}`;
	return [
		jwt({ disableSettingJwtHeader: true }),
		mcp({
			resource: primary,
			resources,
			clientRegistrationDefaultResources: resources,
			loginPage: "/",
			consentPage: CONSENT_PATH,
			scopes: [...MCP_OAUTH_SCOPES],
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			clientRegistrationDefaultApplicationType: "infer",
			clientRegistrationRequirePKCE: true,
			grantTypes: ["authorization_code", "refresh_token"],
			accessTokenExpiresIn: 15 * 60,
			refreshTokenExpiresIn: 30 * 24 * 60 * 60,
			extensions: [grantBindingExtension],
		}),
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
		ponderOAuthGrantPlugin(),
	];
}

/** Rewrites a root /.well-known/* discovery request to Better Auth's /api/auth/.well-known/* path, preserving host headers. */
export function rewriteWellKnownRequest(request: Request, targetPath: string): Request {
	const url = new URL(request.url);
	url.pathname = targetPath;
	return new Request(url, { method: request.method, headers: request.headers });
}

/** OAuth/JWKS/discovery paths that never mutate browser session cache entries. */
export function isOAuthPath(path: string): boolean {
	return path === "/jwks" || path.startsWith("/oauth2/") || path.startsWith("/.well-known/");
}

/** RFC 9728 Protected Resource Metadata scoped dynamically to the request's validated origin. */
export function protectedResourceMetadataResponse(origin: string, method: string): Response {
	if (method !== "GET" && method !== "HEAD") {
		return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
	}
	const response = metadataResponse({
		resource: `${origin}${MCP_PATH}`,
		authorization_servers: [`${origin}/api/auth`],
		bearer_methods_supported: ["header"],
		dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
		scopes_supported: [...MCP_RESOURCE_SCOPES],
	});
	if (method === "HEAD") return new Response(null, { status: response.status, headers: response.headers });
	return response;
}

/** Builds a JSON-RPC 401/403 challenge response compliant with RFC 9728 / RFC 6750 / RFC 9449. */
export function mcpChallengeResponse(error: unknown, resource: string, request: Request, challengeScopes: readonly string[] = MCP_RESOURCE_SCOPES): Response {
	const challenge = createResourceServerChallenge(error, resource, { challengeScopes, request });
	if (!challenge) {
		return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Unauthorized" }, id: null }), {
			status: 401,
			headers: { "Content-Type": "application/json" },
		});
	}
	const headers = new Headers(challenge.headers);
	headers.set("Content-Type", "application/json");
	return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: challenge.message }, id: null }), {
		status: challenge.statusCode,
		headers,
	});
}

/** Builds an RFC 6750 insufficient_scope challenge so MCP clients can trigger step-up auth. */
export function insufficientScopeResponse(origin: string, request: Request, requiredScopes: readonly string[]): Response {
	const resource = `${origin}${MCP_PATH}`;
	return mcpChallengeResponse(createInsufficientScopeError([...requiredScopes]), resource, request, requiredScopes);
}

/** Builds the canonical external MCP request input so DPoP htu verification matches behind TLS proxies. */
function externalResourceInput(origin: string, request: Request) {
	const parsed = new URL(request.url);
	return { ...requestToResourceInput(request), url: `${origin}${MCP_PATH}${parsed.search}` };
}

type VerifiedGrant = { readonly userId: string; readonly clientId: string; readonly consent: StoredConsent; readonly effectiveScopes: Set<string> };

function readGrantClaims(payload: Record<string, unknown>): { userId: string; clientId: string; grantId: string; sid: string } | null {
	const userId = typeof payload.sub === "string" ? payload.sub : "";
	const clientId = typeof payload.azp === "string" ? payload.azp : "";
	const grantId = typeof payload.grant_id === "string" ? payload.grant_id : "";
	if (userId.length === 0 || clientId.length === 0 || grantId.length === 0) return null;
	return { userId, clientId, grantId, sid: typeof payload.sid === "string" ? payload.sid : "" };
}

async function verifyActiveGrant(
	authContext: McpAuthContext,
	payload: Record<string, unknown>,
	resource: string,
	request: Request,
): Promise<{ ok: true; grant: VerifiedGrant } | { ok: false; response: Response }> {
	const claims = readGrantClaims(payload);
	if (claims === null) {
		return { ok: false, response: invalidTokenResponse(resource, request, "Token is missing required claims.") };
	}
	const consent = await findActiveConsent(authContext, claims.userId, claims.clientId);
	if (!consent || consent.id !== claims.grantId) {
		return { ok: false, response: invalidTokenResponse(resource, request, "Authorization has been revoked.") };
	}
	const effectiveScopes = computeEffectiveScopes(parseScopeSet(payload.scope), consent.scopes);
	// Tokens without offline_access remain bound to the browser session that minted them;
	// offline_access tokens survive normal browser sign-out until disconnect, ban, or forced sign-out.
	if (!effectiveScopes.has("offline_access") && claims.sid.length > 0 && !(await isSessionActive(authContext, claims.sid))) {
		return { ok: false, response: invalidTokenResponse(resource, request, "Session has ended.") };
	}
	return { ok: true, grant: { userId: claims.userId, clientId: claims.clientId, consent, effectiveScopes } };
}

/** Verifies an incoming MCP Bearer/DPoP access token AND checks active grant binding and scopes. */
export async function verifyMcpRequest(auth: McpAuthInstance, origin: string, request: Request, requiredScopes?: readonly string[]): Promise<VerifyMcpResult> {
	const resource = `${origin}${MCP_PATH}`;
	const issuer = `${origin}/api/auth`;
	const authContext = await auth.$context;
	const localJwks = getLocalJwksSource(authContext as AuthContext, request);
	const rawToken = extractToken(request.headers.get("authorization"));

	let payload: Record<string, unknown>;
	try {
		payload = await verifyAccessTokenRequest(externalResourceInput(origin, request), {
			...localJwks,
			verifyOptions: { typ: ACCESS_TOKEN_TYPE, issuer, audience: resource, requiredClaims: ["azp", "exp", "sub", "grant_id"] },
			requiredScopes,
			dpop: { replayStore: createDpopReplayStore(authContext.internalAdapter) },
		});
	} catch (error) {
		return { ok: false, response: mcpChallengeResponse(error, resource, request, MCP_RESOURCE_SCOPES) };
	}

	const checked = await verifyActiveGrant(authContext, payload, resource, request);
	if (!checked.ok) return checked;

	const { effectiveScopes } = checked.grant;
	const missing = requiredScopes?.filter((scope) => !effectiveScopes.has(scope)) ?? [];
	if (missing.length > 0) return { ok: false, response: insufficientScopeResponse(origin, request, missing) };

	const exp = typeof payload.exp === "number" ? payload.exp : undefined;
	return {
		ok: true,
		claims: { userId: checked.grant.userId, clientId: checked.grant.clientId, scopes: effectiveScopes, token: rawToken, ...(exp !== undefined && { expiresAt: exp }) },
	};
}

function computeEffectiveScopes(tokenScopes: ReadonlySet<string>, consentScopes: ReadonlyArray<string>): Set<string> {
	const consentSet = new Set(consentScopes);
	const effective = new Set([...tokenScopes].filter((scope) => consentSet.has(scope)));
	if (effective.has(MCP_WRITE_SCOPE) && !effective.has(MCP_READ_SCOPE)) effective.delete(MCP_WRITE_SCOPE);
	return effective;
}

async function isSessionActive(authContext: McpAuthContext, sessionId: string): Promise<boolean> {
	const session = await authContext.adapter.findOne<StoredSession>({
		model: "session",
		where: [{ field: "id", value: sessionId }],
	});
	if (!session) return false;
	if (session.expiresAt === undefined) return true;
	const expiresMs = session.expiresAt instanceof Date ? session.expiresAt.getTime() : Date.parse(String(session.expiresAt));
	return Number.isFinite(expiresMs) && expiresMs > Date.now();
}

function invalidTokenResponse(resource: string, request: Request, description: string): Response {
	const error = new APIError("UNAUTHORIZED", { error: "invalid_token", error_description: description });
	return mcpChallengeResponse(error, resource, request);
}

function parseScopeSet(scope: unknown): Set<string> {
	if (typeof scope !== "string" || scope.trim().length === 0) return new Set();
	return new Set(scope.trim().split(/\s+/));
}

function extractToken(header: string | null): string {
	if (header === null) return "";
	const space = header.indexOf(" ");
	return space === -1 ? "" : header.slice(space + 1).trim();
}
