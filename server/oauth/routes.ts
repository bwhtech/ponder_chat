import { Hono, type MiddlewareHandler } from "hono";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { MCP_PATH, MCP_READ_SCOPE, MCP_RESOURCE_SCOPES, MCP_WRITE_SCOPE } from "../../shared/mcp-auth.ts";
import type { SignedInEnv } from "../auth.ts";
import * as Access from "../auth/Access.ts";
import * as Auth from "../auth/Auth.ts";
import { hasValidMcpResource, mcpResourcesFor } from "../auth/oauth-mcp.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as McpServer from "../mcp-server/McpServer.ts";
import { route } from "../runtime/route.ts";
import { validate } from "../validate.ts";

/**
 * Signed-in browser API for OAuth 2.1 consent review and connected-app revocation:
 * - GET  /api/oauth/consent-info?oauth_query=...  (powers /consent)
 * - GET  /api/oauth/consents                      (powers Settings -> Account -> Connected apps)
 * - DELETE /api/oauth/consents/:id                (revokes consent + all issued tokens immediately)
 *
 * Also exports `guardOAuthConsent`, which protects POST /api/auth/oauth2/consent fail-closed:
 * requires an authoritative DB session, enforces live MCP tool eligibility, validates MCP
 * resource indicators, and enforces the `mcp:read` prerequisite when `mcp:write` is granted.
 */
type Env = SignedInEnv;

const consentInfoQuery = z.object({
	oauth_query: z.string().min(1).max(8_192),
});

const consentDecisionSchema = z.object({
	accept: z.boolean(),
	scope: z.string().optional(),
	oauth_query: z.string().optional(),
});

type ConsentDecision = z.infer<typeof consentDecisionSchema>;

const MCP_SCOPE_SET = new Set<string>(MCP_RESOURCE_SCOPES);

function requestsMcpScope(scopes: ReadonlyArray<string>): boolean {
	return scopes.some((scope) => MCP_SCOPE_SET.has(scope));
}

function splitScopes(raw: string): string[] {
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed.split(/\s+/) : [];
}

export const oauthApi = new Hono<Env>()
	.get("/consent-info", validate("query", consentInfoQuery), (c) => {
		const { oauth_query } = c.req.valid("query");
		const userId = c.get("user").id;
		return route(
			c,
			Effect.gen(function* () {
				const [inspected, principalOpt, appName, originOpt, config] = yield* Effect.all(
					[
						Auth.Auth.use((auth) => auth.inspectOAuthQuery(oauth_query)),
						Access.resolvePrincipal(userId),
						Branding.Branding.use((branding) => branding.appName),
						Auth.strictOrigin(c.req.raw.headers, c.req.raw.url),
						PonderConfig.PonderConfig,
					],
					{ concurrency: "unbounded" },
				);
				if (Option.isNone(originOpt)) return c.json({ error: "Untrusted host." }, 400);
				if (Option.isNone(inspected)) return c.json({ error: "This authorization request is invalid or has expired." }, 400);
				if (requestsMcpScope(inspected.value.scopes) && !hasValidMcpResource(inspected.value.resources, mcpResourcesFor(config.hosts))) {
					return c.json({ error: "This authorization request is missing a valid MCP resource indicator." }, 400);
				}
				if (Option.isNone(principalOpt) || principalOpt.value.banned) return c.json({ error: "This account is not active." }, 403);
				const principal = principalOpt.value;
				const canApprove = yield* McpServer.McpServer.useSync((mcp) => mcp.canAccess(principal));
				return c.json({
					client: {
						id: inspected.value.clientId,
						name: inspected.value.clientName,
						uri: inspected.value.clientUri,
						redirectUri: inspected.value.redirectUri,
					},
					requestedScopes: inspected.value.scopes,
					appName,
					mcpUrl: `${originOpt.value}${MCP_PATH}`,
					principal: {
						email: principal.email,
						name: principal.name,
						role: principal.role,
						adminScope: principal.adminScope,
					},
					canApprove,
					reason: canApprove ? null : `MCP access is currently available only to ${appName} organisation admins.`,
				});
			}),
		);
	})

	.get("/consents", (c) =>
		route(
			c,
			Effect.map(
				Auth.Auth.use((auth) => auth.listOAuthConsents(c.get("user").id)),
				(consents) => c.json({ consents }),
			),
		),
	)

	.delete("/consents/:id", (c) =>
		route(
			c,
			Effect.map(
				Auth.Auth.use((auth) => auth.revokeOAuthConsent(c.get("user").id, c.req.param("id"))),
				(revoked) => (revoked ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404)),
			),
		),
	);

type ParsedConsent = { readonly ok: true; readonly decision: ConsentDecision } | { readonly ok: false; readonly status: 400 | 415; readonly message: string };

async function parseConsentDecision(request: Request): Promise<ParsedConsent> {
	const mediaType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
	if (mediaType !== "application/json") {
		return { ok: false, status: 415, message: "Consent decisions must be sent as application/json." };
	}
	const body: unknown = await request
		.clone()
		.json()
		.catch(() => null);
	const parsed = consentDecisionSchema.safeParse(body);
	if (!parsed.success) {
		return { ok: false, status: 400, message: "Invalid consent decision payload." };
	}
	return { ok: true, decision: parsed.data };
}

function validateMcpGrantDecision(decision: ConsentDecision, inspected: Auth.InspectedOAuthQuery, hosts: ReadonlyArray<string>): string | null {
	const accepted = decision.scope !== undefined ? splitScopes(decision.scope) : inspected.scopes;
	if (requestsMcpScope(accepted) && !hasValidMcpResource(inspected.resources, mcpResourcesFor(hosts))) {
		return "This authorization request is missing a valid MCP resource indicator.";
	}
	if (accepted.includes(MCP_WRITE_SCOPE) && !accepted.includes(MCP_READ_SCOPE)) {
		return "Write access requires read access.";
	}
	return null;
}

const evaluateConsentGate = Effect.fn("OAuth.guardConsent")(function* (headers: Headers, decision: ConsentDecision) {
	// Authoritative DB session lookup (bypassing the 5-minute cookie cache) so revoked or banned
	// sessions cannot slip past the guard while Better Auth's cookie cache is still warm.
	const session = yield* Auth.Auth.use((auth) => auth.getSession(headers));
	if (Option.isNone(session)) return { status: "unauthenticated" as const };
	if (!decision.accept) return { status: "ok" as const };

	const principal = yield* Access.resolvePrincipal(session.value.user.id);
	const canApprove = Option.isSome(principal) && (yield* McpServer.McpServer.useSync((mcp) => mcp.canAccess(principal.value)));
	if (!canApprove) return { status: "forbidden" as const };

	const oauthQuery = decision.oauth_query ?? "";
	if (oauthQuery.length === 0) return { status: "bad_request" as const, message: "Missing authorization request query." };

	const [inspected, config] = yield* Effect.all([Auth.Auth.use((auth) => auth.inspectOAuthQuery(oauthQuery)), PonderConfig.PonderConfig], { concurrency: "unbounded" });
	if (Option.isNone(inspected)) return { status: "bad_request" as const, message: "This authorization request is invalid or has expired." };

	const scopeError = validateMcpGrantDecision(decision, inspected.value, config.hosts);
	if (scopeError !== null) return { status: "bad_request" as const, message: scopeError };
	return { status: "ok" as const };
});

/**
 * Fail-closed server-side consent gate: requires application/json and an authoritative DB session,
 * refuses approval unless the signed-in principal qualifies for at least one MCP tool, requires valid
 * MCP resource indicators for MCP scopes, and requires `mcp:read` whenever `mcp:write` is accepted.
 */
export const guardOAuthConsent: MiddlewareHandler = async (c, next) => {
	if (c.req.method !== "POST" || c.req.path !== "/api/auth/oauth2/consent") return next();
	const parsed = await parseConsentDecision(c.req.raw);
	if (!parsed.ok) {
		return c.json({ error: "invalid_request", error_description: parsed.message }, parsed.status);
	}

	const check = await route(c, evaluateConsentGate(c.req.raw.headers, parsed.decision));
	if (check.status === "unauthenticated") {
		return c.json({ error: "login_required", error_description: "Sign in to approve this authorization request." }, 401);
	}
	if (check.status === "forbidden") {
		return c.json({ error: "access_denied", error_description: "Your account does not currently have access to MCP tools." }, 403);
	}
	if (check.status === "bad_request") {
		return c.json({ error: "invalid_request", error_description: check.message }, 400);
	}
	return next();
};
