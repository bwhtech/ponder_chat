import { createHash } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { decodeJwt } from "jose";
import type { MinimalAdapter, StoredConsent } from "./oauth-consents.ts";

/**
 * Better Auth plugin that cryptographically binds every authorization code, refresh token,
 * JWT access token, and OIDC UserInfo call to the exact `oauthConsent.id` generation active
 * when the grant was created — with zero TOCTOU across disconnect + reconnect races.
 */
const CODE_BINDING_PREFIX = "ponder:code-grant:";
const REFRESH_BINDING_PREFIX = "ponder:rt-grant:";
const OPAQUE_TOKEN_BINDING_PREFIX = "ponder:at-grant:";
const CODE_TTL_MS = 15 * 60 * 1000;
const OPAQUE_TOKEN_TTL_MS = 15 * 60 * 1000;
const REFRESH_TTL_MS = 31 * 24 * 60 * 60 * 1000;
const CODE_ISSUING_PATHS = new Set(["/oauth2/authorize", "/oauth2/consent", "/magic-link/verify", "/sign-in/email-otp", "/callback/:id"]);

type VerificationRow = { id: string; identifier: string; value: string; expiresAt?: Date | string };
type StoredUserBan = { id: string; banned?: boolean | null; banExpires?: Date | string | null };
type BindingAdapter = MinimalAdapter & {
	create: <T>(data: { model: string; data: Record<string, unknown> }) => Promise<T>;
};

/** Validated `oauthConsent.id` carried from `before /oauth2/token` to JWT claim issuance and refresh binding. */
const verifiedGrants = new WeakMap<object, string>();
/** `verification.id` of the code grant binding to delete in `after /oauth2/token` once exchange succeeds. */
const pendingCodeBindingDeletes = new WeakMap<object, string>();
/** Exact `oauthConsent.id` created, updated, or matched during a code-issuing request (avoids post-hoc lookup TOCTOU). */
const issuedConsents = new WeakMap<object, string>();

/** Returns the exact `oauthConsent.id` verified in `before /oauth2/token` for this request context. */
export function getVerifiedGrantId(ctxContext: object): string | undefined {
	return verifiedGrants.get(ctxContext);
}

function hashSecret(value: string): string {
	return createHash("sha256").update(value).digest("base64url");
}

function fieldString(obj: unknown, key: string): string | undefined {
	if (typeof obj !== "object" || obj === null || !(key in obj)) return undefined;
	const value = (obj as Record<string, unknown>)[key];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isBannedUser(user: StoredUserBan | null | undefined): boolean {
	if (!user || user.banned !== true) return false;
	if (user.banExpires === null || user.banExpires === undefined) return true;
	const expiresMs = user.banExpires instanceof Date ? user.banExpires.getTime() : Date.parse(user.banExpires);
	return Number.isNaN(expiresMs) || expiresMs > Date.now();
}

function extractRedirectUrl(returned: unknown): string | undefined {
	if (returned instanceof Response) return returned.headers.get("location") ?? undefined;
	if (isAPIError(returned)) {
		const raw = (returned as { headers?: Headers | Record<string, string | undefined> }).headers;
		if (raw instanceof Headers) return raw.get("location") ?? undefined;
		if (raw !== undefined) return raw.location ?? raw.Location;
	}
	return fieldString(returned, "url");
}

function extractCodeFromRedirect(returned: unknown): string | undefined {
	const location = extractRedirectUrl(returned);
	if (location === undefined) return undefined;
	try {
		const code = new URL(location, "http://localhost").searchParams.get("code");
		return code !== null && code.length > 0 ? code : undefined;
	} catch {
		return undefined;
	}
}

function whereIdValue(arg: unknown): string | undefined {
	if (typeof arg !== "object" || arg === null || !("where" in arg)) return undefined;
	const where = (arg as { where?: unknown }).where;
	if (!Array.isArray(where)) return undefined;
	for (const clause of where) {
		if (fieldString(clause, "field") === "id") return fieldString(clause, "value");
	}
	return undefined;
}

/**
 * Per-request adapter proxy capturing the exact `oauthConsent.id` created, updated, or matched
 * while handling `/oauth2/authorize`, `/oauth2/consent`, or post-sign-in continuation.
 */
function wrapConsentTrackingAdapter<A extends object>(adapter: A, ctxContext: object): A {
	return new Proxy(adapter, {
		get(target, prop, receiver) {
			const original: unknown = Reflect.get(target, prop, receiver);
			if (typeof original !== "function") return original;
			if (prop !== "create" && prop !== "update" && prop !== "findOne") return (original as (...a: unknown[]) => unknown).bind(target);
			return async (...args: unknown[]) => {
				const result: unknown = await (original as (...a: unknown[]) => Promise<unknown>).apply(target, args);
				if (fieldString(args[0], "model") === "oauthConsent") {
					const rowId = fieldString(result, "id") ?? (prop === "update" ? whereIdValue(args[0]) : undefined);
					if (rowId !== undefined && (prop !== "findOne" || !issuedConsents.has(ctxContext))) {
						issuedConsents.set(ctxContext, rowId);
					}
				}
				return result;
			};
		},
	});
}

async function storeGrantBinding(adapter: BindingAdapter, identifier: string, consentId: string, ttlMs: number): Promise<void> {
	const existing = await adapter.findOne<VerificationRow>({
		model: "verification",
		where: [{ field: "identifier", value: identifier }],
	});
	if (existing) return;
	const now = new Date();
	await adapter.create({
		model: "verification",
		data: {
			identifier,
			value: consentId,
			expiresAt: new Date(now.getTime() + ttlMs),
			createdAt: now,
			updatedAt: now,
		},
	});
}

async function requireActiveGrantBinding(adapter: MinimalAdapter, identifier: string): Promise<{ bindingId: string; consentId: string }> {
	const binding = await adapter.findOne<VerificationRow>({
		model: "verification",
		where: [{ field: "identifier", value: identifier }],
	});
	if (!binding) {
		throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "Authorization grant is no longer valid." });
	}
	const consent = await adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "id", value: binding.value }],
	});
	if (!consent) {
		throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "Authorization has been revoked." });
	}
	return { bindingId: binding.id, consentId: consent.id };
}

async function handleTokenBefore(ctx: { body?: unknown; context: { adapter: MinimalAdapter } }): Promise<{ consentId: string; codeBindingId?: string } | undefined> {
	const grantType = fieldString(ctx.body, "grant_type");
	if (grantType === "authorization_code") {
		const code = fieldString(ctx.body, "code");
		if (code === undefined) return undefined;
		const { bindingId, consentId } = await requireActiveGrantBinding(ctx.context.adapter, `${CODE_BINDING_PREFIX}${hashSecret(code)}`);
		return { consentId, codeBindingId: bindingId };
	}
	if (grantType === "refresh_token") {
		const refreshToken = fieldString(ctx.body, "refresh_token");
		if (refreshToken === undefined) return undefined;
		const { consentId } = await requireActiveGrantBinding(ctx.context.adapter, `${REFRESH_BINDING_PREFIX}${hashSecret(refreshToken)}`);
		return { consentId };
	}
	return undefined;
}

function extractAuthToken(authHeader: string | null): string | null {
	if (authHeader === null) return null;
	const match = /^(?:Bearer|DPoP)\s+(\S+)$/i.exec(authHeader.trim());
	return match?.[1] ?? null;
}

function parseScopeSet(raw: unknown): Set<string> {
	if (typeof raw !== "string") return new Set();
	return new Set(raw.split(/\s+/).filter((s) => s.length > 0));
}

function invalidUserInfoToken(description: string): APIError {
	return new APIError("UNAUTHORIZED", { error: "invalid_token", error_description: description });
}

function parseTimestampMs(value: Date | string | undefined): number {
	if (value instanceof Date) return value.getTime();
	if (typeof value === "string") return Date.parse(value);
	return 0;
}

async function verifyUserInfoSession(adapter: MinimalAdapter, payload: Record<string, unknown>): Promise<void> {
	const sid = fieldString(payload, "sid");
	const scopes = parseScopeSet(payload.scope);
	if (scopes.has("offline_access") || sid === undefined) return;
	const session = await adapter.findOne<{ id: string; expiresAt?: Date | string }>({
		model: "session",
		where: [{ field: "id", value: sid }],
	});
	const expiresMs = parseTimestampMs(session?.expiresAt);
	if (!session || Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
		throw invalidUserInfoToken("Session has ended.");
	}
}

function decodeJwtOrNull(rawToken: string): Record<string, unknown> | null {
	try {
		return decodeJwt(rawToken);
	} catch {
		return null;
	}
}

function readUserInfoClaims(payload: Record<string, unknown>): { userId: string; clientId: string; grantId: string } | null {
	const userId = fieldString(payload, "sub");
	const clientId = fieldString(payload, "azp");
	const grantId = fieldString(payload, "grant_id");
	if (userId === undefined || clientId === undefined || grantId === undefined) return null;
	return { userId, clientId, grantId };
}

function extractRawUserInfoToken(ctx: { headers?: Headers; body?: unknown }): string | null {
	const header = ctx.headers?.get("authorization")?.trim() ?? "";
	if (header.length > 0) {
		const token = extractAuthToken(header);
		if (token === null) throw invalidUserInfoToken("Unsupported authorization header.");
		return token;
	}
	return fieldString(ctx.body, "access_token") ?? null;
}

async function verifyOpaqueUserInfoToken(ctxContext: object, adapter: MinimalAdapter, rawToken: string): Promise<void> {
	const binding = await adapter.findOne<VerificationRow>({
		model: "verification",
		where: [{ field: "identifier", value: `${OPAQUE_TOKEN_BINDING_PREFIX}${hashSecret(rawToken)}` }],
	});
	if (!binding) throw invalidUserInfoToken("Authorization has been revoked.");
	const consent = await adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "id", value: binding.value }],
	});
	if (!consent) throw invalidUserInfoToken("Authorization has been revoked.");
	if (typeof consent.userId === "string" && consent.userId.length > 0) {
		const user = await adapter.findOne<StoredUserBan>({
			model: "user",
			where: [{ field: "id", value: consent.userId }],
		});
		if (isBannedUser(user)) throw invalidUserInfoToken("This account is not active.");
	}
	verifiedGrants.set(ctxContext, consent.id);
}

/**
 * Enforces immediate consent-generation & ban revocation on OIDC `/oauth2/userinfo`
 * for both JWT and opaque access tokens (matching `/mcp` revocation semantics).
 */
async function handleUserInfoBefore(ctx: { headers?: Headers; body?: unknown; context: { adapter: MinimalAdapter } }): Promise<void> {
	const rawToken = extractRawUserInfoToken(ctx);
	if (rawToken === null) return;
	if (rawToken.split(".").length !== 3) {
		await verifyOpaqueUserInfoToken(ctx.context, ctx.context.adapter, rawToken);
		return;
	}
	const payload = decodeJwtOrNull(rawToken);
	if (payload === null) return;
	const claims = readUserInfoClaims(payload);
	if (claims === null) throw invalidUserInfoToken("Token is missing required grant claims.");
	const consent = await ctx.context.adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "id", value: claims.grantId }],
	});
	if (!consent || consent.userId !== claims.userId || consent.clientId !== claims.clientId) {
		throw invalidUserInfoToken("Authorization has been revoked.");
	}
	const user = await ctx.context.adapter.findOne<StoredUserBan>({
		model: "user",
		where: [{ field: "id", value: claims.userId }],
	});
	if (isBannedUser(user)) {
		throw invalidUserInfoToken("This account is not active.");
	}
	await verifyUserInfoSession(ctx.context.adapter, payload);
	verifiedGrants.set(ctx.context, consent.id);
}

/** Better Auth plugin binding auth codes, refresh tokens, JWTs, and UserInfo to `oauthConsent.id`. */
export function ponderOAuthGrantPlugin(): BetterAuthPlugin {
	return {
		id: "ponder-oauth-grant-binding",
		hooks: {
			before: [
				{
					matcher: (ctx) => ctx.path !== undefined && CODE_ISSUING_PATHS.has(ctx.path),
					handler: createAuthMiddleware(async (ctx) => {
						ctx.context.adapter = wrapConsentTrackingAdapter(ctx.context.adapter, ctx.context);
					}),
				},
				{
					matcher: (ctx) => ctx.path === "/oauth2/token",
					handler: createAuthMiddleware(async (ctx) => {
						const verified = await handleTokenBefore({ body: ctx.body, context: { adapter: ctx.context.adapter } });
						if (verified === undefined) return;
						verifiedGrants.set(ctx.context, verified.consentId);
						if (verified.codeBindingId !== undefined) pendingCodeBindingDeletes.set(ctx.context, verified.codeBindingId);
					}),
				},
				{
					matcher: (ctx) => ctx.path === "/oauth2/userinfo",
					handler: createAuthMiddleware(async (ctx) => {
						await handleUserInfoBefore({ headers: ctx.headers, body: ctx.body, context: ctx.context });
					}),
				},
			],
			after: [
				{
					matcher: (ctx) => ctx.path !== undefined && CODE_ISSUING_PATHS.has(ctx.path),
					handler: createAuthMiddleware(async (ctx) => {
						const code = extractCodeFromRedirect(ctx.context.returned);
						if (code === undefined) return;
						const consentId = issuedConsents.get(ctx.context);
						if (consentId === undefined) return;
						await storeGrantBinding(ctx.context.adapter, `${CODE_BINDING_PREFIX}${hashSecret(code)}`, consentId, CODE_TTL_MS);
					}),
				},
				{
					matcher: (ctx) => ctx.path === "/oauth2/token",
					handler: createAuthMiddleware(async (ctx) => {
						if (isAPIError(ctx.context.returned)) return;
						const codeBindingId = pendingCodeBindingDeletes.get(ctx.context);
						if (codeBindingId !== undefined) {
							await ctx.context.adapter.delete({ model: "verification", where: [{ field: "id", value: codeBindingId }] });
						}
						const grantId = verifiedGrants.get(ctx.context);
						if (grantId === undefined) return;
						const accessToken = fieldString(ctx.context.returned, "access_token");
						if (accessToken !== undefined && accessToken.split(".").length !== 3) {
							await storeGrantBinding(ctx.context.adapter, `${OPAQUE_TOKEN_BINDING_PREFIX}${hashSecret(accessToken)}`, grantId, OPAQUE_TOKEN_TTL_MS);
						}
						const refreshToken = fieldString(ctx.context.returned, "refresh_token");
						if (refreshToken !== undefined) {
							await storeGrantBinding(ctx.context.adapter, `${REFRESH_BINDING_PREFIX}${hashSecret(refreshToken)}`, grantId, REFRESH_TTL_MS);
						}
					}),
				},
			],
		},
	};
}
