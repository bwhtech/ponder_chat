import { createHash, randomBytes } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MCP_READ_SCOPE, MCP_RESOURCE_SCOPES, MCP_WRITE_SCOPE } from "../../shared/mcp-auth.ts";
import {
	DISABLED_OAUTH_PATHS,
	hasValidMcpResource,
	inspectOAuthQuery,
	insufficientScopeResponse,
	isOAuthPath,
	listUserConsents,
	mcpAuthPlugins,
	mcpResourcesFor,
	protectedResourceMetadataResponse,
	revokeAllUserOAuthTokens,
	revokeUserConsent,
	rewriteWellKnownRequest,
	verifyMcpRequest,
	type McpAuthInstance,
} from "./oauth-mcp.ts";

const SECRET = "test-oauth-mcp-secret-0123456789abcdef";
const ORIGIN = "https://chat.acme.test";
const RESOURCE = `${ORIGIN}/mcp`;

function pkcePair() {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}

/** Boots a real Better Auth instance backed by its in-memory adapter with our exact MCP plugins & disabledPaths. */
async function createTestOAuthProvider() {
	const db: Record<string, unknown[]> = {
		user: [],
		session: [],
		account: [],
		verification: [],
		jwks: [],
		oauthClient: [],
		oauthClientAssertion: [],
		oauthClientResource: [],
		oauthConsent: [],
		oauthAccessToken: [],
		oauthRefreshToken: [],
		oauthResource: [],
	};
	const auth = betterAuth({
		appName: "Acme Chat",
		secret: SECRET,
		baseURL: { allowedHosts: ["chat.acme.test"] },
		trustedOrigins: [ORIGIN],
		database: memoryAdapter(db),
		disabledPaths: ["/token", ...DISABLED_OAUTH_PATHS],
		user: {
			additionalFields: {
				role: { type: "string", required: false },
				banned: { type: "boolean", required: false, defaultValue: false },
				banExpires: { type: "date", required: false },
			},
		},
		plugins: [...mcpAuthPlugins(["chat.acme.test"])],
	});

	const ctx = await auth.$context;
	const createdUser = await ctx.adapter.create<{ id: string }>({
		model: "user",
		data: {
			email: "boss@acme.test",
			name: "Boss",
			emailVerified: true,
			role: "admin",
			banned: false,
			createdAt: new Date(),
			updatedAt: new Date(),
		},
	});
	const userId = createdUser.id;

	const session = await ctx.internalAdapter.createSession(userId);
	const signedCookie = await signSessionCookie(session.token);
	return { auth, db, ctx, userId, sessionId: session.id, cookie: `better-auth.session_token=${signedCookie}` };
}

async function signSessionCookie(token: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
	const b64 = Buffer.from(mac).toString("base64");
	return encodeURIComponent(`${token}.${b64}`);
}

async function registerClient(auth: { handler: (req: Request) => Promise<Response> }, name = "Claude Code") {
	const res = await auth.handler(
		new Request(`${ORIGIN}/api/auth/oauth2/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Host: "chat.acme.test" },
			body: JSON.stringify({
				client_name: name,
				redirect_uris: ["http://127.0.0.1:43210/callback"],
				token_endpoint_auth_method: "none",
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
			}),
		}),
	);
	assert.strictEqual(res.status, 201);
	return (await res.json()) as { client_id: string };
}

type AuthorizeInput = {
	auth: { handler: (req: Request) => Promise<Response> };
	cookie: string;
	clientId: string;
	scope: string;
	dpop?: { privateKey: CryptoKey; publicJwk: Record<string, unknown> };
};

async function obtainAuthorizationCode({ auth, cookie, clientId, scope }: Omit<AuthorizeInput, "dpop">) {
	const { verifier, challenge } = pkcePair();
	const authorizeUrl = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientId);
	authorizeUrl.searchParams.set("redirect_uri", "http://127.0.0.1:43210/callback");
	authorizeUrl.searchParams.set("scope", scope);
	authorizeUrl.searchParams.set("resource", RESOURCE);
	authorizeUrl.searchParams.set("code_challenge", challenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");
	authorizeUrl.searchParams.set("state", "st-1");

	const authRes = await auth.handler(
		new Request(authorizeUrl, {
			method: "GET",
			headers: { Cookie: cookie, Host: "chat.acme.test" },
		}),
	);
	assert.strictEqual(authRes.status, 302);
	const location = authRes.headers.get("location") ?? "";

	let codeUrl: URL;
	if (location.startsWith("/consent") || location.includes("/consent?")) {
		const consentUrl = new URL(location, ORIGIN);
		const oauthQuery = consentUrl.search.slice(1);
		const consentRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: cookie, Host: "chat.acme.test", Origin: ORIGIN },
				body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
			}),
		);
		assert.strictEqual(consentRes.status, 200);
		const consentBody = (await consentRes.json()) as { url: string };
		codeUrl = new URL(consentBody.url);
	} else {
		codeUrl = new URL(location);
	}

	const code = codeUrl.searchParams.get("code") ?? "";
	assert.isAbove(code.length, 0);
	return { code, verifier, oauthQuery: location.includes("?") ? location.split("?")[1] : "" };
}

async function exchangeAuthorizationCode({
	auth,
	clientId,
	code,
	verifier,
	dpop,
}: {
	auth: { handler: (req: Request) => Promise<Response> };
	clientId: string;
	code: string;
	verifier: string;
	dpop?: { privateKey: CryptoKey; publicJwk: Record<string, unknown> };
}) {
	const tokenHeaders: Record<string, string> = {
		"Content-Type": "application/x-www-form-urlencoded",
		Host: "chat.acme.test",
	};
	if (dpop) {
		tokenHeaders.DPoP = await buildDpopProof({ privateKey: dpop.privateKey, publicJwk: dpop.publicJwk, htm: "POST", htu: `${ORIGIN}/api/auth/oauth2/token` });
	}
	const tokenRes = await auth.handler(
		new Request(`${ORIGIN}/api/auth/oauth2/token`, {
			method: "POST",
			headers: tokenHeaders,
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: clientId,
				code,
				redirect_uri: "http://127.0.0.1:43210/callback",
				code_verifier: verifier,
				resource: RESOURCE,
			}),
		}),
	);
	return { status: tokenRes.status, body: (await tokenRes.json()) as { access_token?: string; refresh_token?: string; error?: string } };
}

async function authorizeAndConsent({ auth, cookie, clientId, scope, dpop }: AuthorizeInput) {
	const { code, verifier, oauthQuery } = await obtainAuthorizationCode({ auth, cookie, clientId, scope });
	const exchanged = await exchangeAuthorizationCode({ auth, clientId, code, verifier, dpop });
	return { ...exchanged, oauthQuery };
}

type DpopProofInput = {
	privateKey: CryptoKey;
	publicJwk: Record<string, unknown>;
	htm: string;
	htu: string;
	accessToken?: string;
};

async function buildDpopProof({ privateKey, publicJwk, htm, htu, accessToken }: DpopProofInput): Promise<string> {
	const claims: Record<string, unknown> = {
		jti: randomBytes(16).toString("base64url"),
		htm,
		htu,
		iat: Math.floor(Date.now() / 1000),
	};
	if (accessToken !== undefined) {
		claims.ath = createHash("sha256").update(accessToken).digest("base64url");
	}
	return new SignJWT(claims).setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: publicJwk }).sign(privateKey);
}

describe("oauth-mcp helpers & real OAuth 2.1 provider flow", () => {
	it("derives canonical MCP resource URLs, validates resource lists, and classifies OAuth paths", () => {
		assert.deepStrictEqual(mcpResourcesFor(["chat.acme.test", "localhost:3500", "127.0.0.1:4000", "chat.acme.test"]), [
			"https://chat.acme.test/mcp",
			"http://localhost:3500/mcp",
			"http://127.0.0.1:4000/mcp",
		]);
		assert.isTrue(hasValidMcpResource([RESOURCE], [RESOURCE]));
		assert.isFalse(hasValidMcpResource([], [RESOURCE]));
		assert.isFalse(hasValidMcpResource(["https://evil.test/mcp"], [RESOURCE]));

		assert.isTrue(isOAuthPath("/jwks"));
		assert.isTrue(isOAuthPath("/oauth2/token"));
		assert.isTrue(isOAuthPath("/.well-known/oauth-authorization-server"));
		assert.isFalse(isOAuthPath("/sign-out"));

		const rewritten = rewriteWellKnownRequest(
			new Request(`${ORIGIN}/.well-known/openid-configuration`, { headers: { Host: "chat.acme.test" } }),
			"/api/auth/.well-known/openid-configuration",
		);
		assert.strictEqual(new URL(rewritten.url).pathname, "/api/auth/.well-known/openid-configuration");
	});

	it("serves RFC 9728 Protected Resource Metadata and 403 insufficient_scope challenges", async () => {
		const metaRes = protectedResourceMetadataResponse(ORIGIN, "GET");
		assert.strictEqual(metaRes.status, 200);
		const body = (await metaRes.json()) as Record<string, unknown>;
		assert.strictEqual(body.resource, RESOURCE);
		assert.deepStrictEqual(body.authorization_servers, [`${ORIGIN}/api/auth`]);
		assert.deepStrictEqual(body.scopes_supported, [...MCP_RESOURCE_SCOPES]);
		assert.strictEqual(protectedResourceMetadataResponse(ORIGIN, "HEAD").status, 200);
		assert.strictEqual(protectedResourceMetadataResponse(ORIGIN, "POST").status, 405);

		const stepUp = insufficientScopeResponse(ORIGIN, new Request(RESOURCE, { method: "POST" }), [MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
		assert.strictEqual(stepUp.status, 403);
		const header = stepUp.headers.get("www-authenticate") ?? "";
		assert.include(header, 'error="insufficient_scope"');
		assert.include(header, "mcp:write");
	});

	it("runs real DCR -> PKCE -> consent -> at+jwt issuance -> verifyMcpRequest -> disconnect + reconnect replay rejection", async () => {
		const { auth, userId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;

		for (const disabledPath of ["/oauth2/update-consent", "/oauth2/delete-consent", "/oauth2/create-client", "/token"]) {
			const res = await auth.handler(new Request(`${ORIGIN}/api/auth${disabledPath}`, { method: "POST", headers: { Cookie: cookie, Host: "chat.acme.test" } }));
			assert.strictEqual(res.status, 404, `expected ${disabledPath} to be disabled`);
		}

		const client = await registerClient(auth, "Claude Code");
		const first = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid offline_access mcp:read mcp:write" });
		assert.strictEqual(first.status, 200);
		const token1 = first.body.access_token ?? "";
		assert.isAbove(token1.length, 0);

		const inspected = await inspectOAuthQuery(mcpAuth, SECRET, first.oauthQuery);
		assert.strictEqual(inspected?.clientName, "Claude Code");
		assert.deepStrictEqual(inspected?.resources, [RESOURCE]);
		assert.isNull(await inspectOAuthQuery(mcpAuth, SECRET, `${first.oauthQuery}&tampered=1`));

		const verified = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${token1}` } }), [MCP_READ_SCOPE]);
		if (!verified.ok) return assert.fail("expected valid token");
		assert.strictEqual(verified.claims.userId, userId);
		assert.strictEqual(verified.claims.clientId, client.client_id);
		assert.isTrue(verified.claims.scopes.has(MCP_WRITE_SCOPE));

		const wrongOrigin = await verifyMcpRequest(
			mcpAuth,
			"https://other.acme.test",
			new Request("https://other.acme.test/mcp", { method: "POST", headers: { Authorization: `Bearer ${token1}` } }),
		);
		assert.isFalse(wrongOrigin.ok);

		const consents = await listUserConsents(mcpAuth, userId);
		const activeConsent = consents.at(0);
		if (activeConsent === undefined) return assert.fail("expected 1 consent");
		assert.isTrue(await revokeUserConsent(mcpAuth, userId, activeConsent.id));
		const afterDisconnect = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${token1}` } }));
		assert.isFalse(afterDisconnect.ok);

		// Reconnecting the exact same client creates a new grant_id; old token1 MUST stay permanently invalid!
		const reconnected = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid offline_access mcp:read" });
		assert.strictEqual(reconnected.status, 200);
		const token2 = reconnected.body.access_token ?? "";
		const replayOld = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${token1}` } }));
		assert.isFalse(replayOld.ok);
		const acceptNew = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${token2}` } }), [MCP_READ_SCOPE]);
		assert.isTrue(acceptNew.ok);
	});

	it("verifies DPoP-bound tokens behind a TLS-terminating proxy using external HTTPS htu", async () => {
		const { auth, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "DPoP Agent");
		const keyPair = await generateKeyPair("ES256", { extractable: true });
		const publicJwk = (await exportJWK(keyPair.publicKey)) as Record<string, unknown>;

		const issued = await authorizeAndConsent({
			auth,
			cookie,
			clientId: client.client_id,
			scope: "openid mcp:read",
			dpop: { privateKey: keyPair.privateKey, publicJwk },
		});
		assert.strictEqual(issued.status, 200);
		const accessToken = issued.body.access_token ?? "";

		const dpopProof = await buildDpopProof({ privateKey: keyPair.privateKey, publicJwk, htm: "POST", htu: RESOURCE, accessToken });
		const proxiedReq = new Request("http://127.0.0.1:3500/mcp", {
			method: "POST",
			headers: {
				Host: "chat.acme.test",
				"X-Forwarded-Proto": "https",
				Authorization: `DPoP ${accessToken}`,
				DPoP: dpopProof,
			},
		});
		const verified = await verifyMcpRequest(mcpAuth, ORIGIN, proxiedReq, [MCP_READ_SCOPE]);
		assert.isTrue(verified.ok);
	});

	it("invalidates tokens immediately on forced sign-out/ban, blocks refresh, and rejects old tokens after unban+reconnect", async () => {
		const { auth, ctx, userId, sessionId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Cursor");

		const issued = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid offline_access mcp:read mcp:write" });
		assert.strictEqual(issued.status, 200);
		const oldToken = issued.body.access_token ?? "";
		const refreshToken = issued.body.refresh_token ?? "";
		assert.isAbove(refreshToken.length, 0);

		await revokeAllUserOAuthTokens(mcpAuth, userId);

		const afterRevoke = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${oldToken}` } }));
		assert.isFalse(afterRevoke.ok);

		const refreshRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "chat.acme.test" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: refreshToken,
					resource: RESOURCE,
				}),
			}),
		);
		assert.strictEqual(refreshRes.status, 400);

		const fresh = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read" });
		assert.strictEqual(fresh.status, 200);
		const replayAfterReconnect = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${oldToken}` } }));
		assert.isFalse(replayAfterReconnect.ok);

		// Non-offline_access token (session-bound) stops working as soon as its browser session ends.
		const sessionToken = fresh.body.access_token ?? "";
		assert.isTrue((await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${sessionToken}` } }))).ok);
		await ctx.adapter.delete({ model: "session", where: [{ field: "id", value: sessionId }] });
		const afterSessionEnd = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${sessionToken}` } }));
		assert.isFalse(afterSessionEnd.ok);
	});

	it("prevents an outstanding authorization code or surviving refresh token from reviving after disconnect + reconnect, while offline_access survives browser sign-out", async () => {
		const { auth, ctx, userId, sessionId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Codex");

		// 1. Obtain an authorization code under consent C1 without exchanging it yet.
		const pendingCode = await obtainAuthorizationCode({ auth, cookie, clientId: client.client_id, scope: "openid offline_access mcp:read mcp:write" });
		const initialConsents = await listUserConsents(mcpAuth, userId);
		const firstConsent = initialConsents.at(0);
		if (firstConsent === undefined) return assert.fail("expected consent C1");

		// Disconnect C1, then immediately reconnect the exact same client (creates C2).
		assert.isTrue(await revokeUserConsent(mcpAuth, userId, firstConsent.id));
		const reconnected = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid offline_access mcp:read" });
		assert.strictEqual(reconnected.status, 200);

		// Attempting to exchange the old code from C1 MUST fail even though C2 is now active!
		const staleExchange = await exchangeAuthorizationCode({ auth, clientId: client.client_id, code: pendingCode.code, verifier: pendingCode.verifier });
		assert.strictEqual(staleExchange.status, 400);
		assert.strictEqual(staleExchange.body.error, "invalid_grant");

		// 2. offline_access JWT survives browser session deletion until explicit disconnect/ban/forced sign-out.
		const offlineToken = reconnected.body.access_token ?? "";
		const offlineRefresh = reconnected.body.refresh_token ?? "";
		await ctx.adapter.delete({ model: "session", where: [{ field: "id", value: sessionId }] });
		const stillWorks = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${offlineToken}` } }), [MCP_READ_SCOPE]);
		assert.isTrue(stillWorks.ok);

		// 3. Even if a refresh token row survived deletion/rotation race after consent C2 was deleted and C3 created,
		// grant-generation binding rejects refreshing C2's refresh token under C3.
		const c2List = await listUserConsents(mcpAuth, userId);
		const c2 = c2List.at(0);
		if (c2 === undefined) return assert.fail("expected consent C2");
		await ctx.adapter.delete({ model: "oauthConsent", where: [{ field: "id", value: c2.id }] });
		await ctx.adapter.create({
			model: "oauthConsent",
			data: { clientId: client.client_id, userId, scopes: ["openid", "offline_access", "mcp:read"], createdAt: new Date(), updatedAt: new Date() },
		});
		const staleRefresh = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "chat.acme.test" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: offlineRefresh,
					resource: RESOURCE,
				}),
			}),
		);
		assert.strictEqual(staleRefresh.status, 400);
		assert.strictEqual(((await staleRefresh.json()) as { error?: string }).error, "invalid_grant");
	});

	it("binds authorization codes issued directly by /oauth2/authorize when consent already exists", async () => {
		const { auth, userId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Repeat Agent");

		// First connect creates consent; second /oauth2/authorize auto-approves directly without /consent.
		const first = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read" });
		assert.strictEqual(first.status, 200);

		const repeat = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read" });
		assert.strictEqual(repeat.status, 200);
		const verified = await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${repeat.body.access_token ?? ""}` } }), [
			MCP_READ_SCOPE,
		]);
		assert.isTrue(verified.ok);

		// A pending auto-approved code also fails after disconnect + reconnect.
		const pendingAuto = await obtainAuthorizationCode({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read" });
		const active = (await listUserConsents(mcpAuth, userId)).at(0);
		if (active === undefined) return assert.fail("expected active consent");
		assert.isTrue(await revokeUserConsent(mcpAuth, userId, active.id));
		const reconnected = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read" });
		assert.strictEqual(reconnected.status, 200);
		const staleAuto = await exchangeAuthorizationCode({ auth, clientId: client.client_id, code: pendingAuto.code, verifier: pendingAuto.verifier });
		assert.strictEqual(staleAuto.status, 400);
		assert.strictEqual(staleAuto.body.error, "invalid_grant");
	});

	it("rotates refresh tokens across multiple refreshes and revokes OIDC /oauth2/userinfo immediately on disconnect", async () => {
		const { auth, userId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Rotating Agent");

		const initial = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid email offline_access mcp:read" });
		assert.strictEqual(initial.status, 200);
		const rt1 = initial.body.refresh_token ?? "";
		const at1 = initial.body.access_token ?? "";
		assert.isAbove(rt1.length, 0);

		// /oauth2/userinfo succeeds while connected.
		const userInfoBefore = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${at1}` },
			}),
		);
		assert.strictEqual(userInfoBefore.status, 200);
		const infoBody = (await userInfoBefore.json()) as { email?: string };
		assert.strictEqual(infoBody.email, "boss@acme.test");

		// First refresh (with resource) succeeds and mints a working access token + rotated refresh token.
		const refresh1Res = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "chat.acme.test" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: rt1,
					resource: RESOURCE,
				}),
			}),
		);
		assert.strictEqual(refresh1Res.status, 200);
		const refresh1Body = (await refresh1Res.json()) as { access_token?: string; refresh_token?: string };
		const at2 = refresh1Body.access_token ?? "";
		const rt2 = refresh1Body.refresh_token ?? "";
		assert.isAbove(at2.length, 0);
		assert.isAbove(rt2.length, 0);
		assert.isTrue((await verifyMcpRequest(mcpAuth, ORIGIN, new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${at2}` } }), [MCP_READ_SCOPE])).ok);

		// Second refresh (without resource) also succeeds and keeps working.
		const refresh2Res = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "chat.acme.test" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: rt2,
				}),
			}),
		);
		assert.strictEqual(refresh2Res.status, 200);

		// Disconnect immediately invalidates /oauth2/userinfo for the previously issued JWT (even while browser session stays alive).
		const active = (await listUserConsents(mcpAuth, userId)).at(0);
		if (active === undefined) return assert.fail("expected active consent");
		assert.isTrue(await revokeUserConsent(mcpAuth, userId, active.id));

		const userInfoAfterDisconnect = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${at2}` },
			}),
		);
		assert.strictEqual(userInfoAfterDisconnect.status, 401);

		const userInfoPostAfterDisconnect = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "POST",
				headers: { Host: "chat.acme.test", "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ access_token: at2 }),
			}),
		);
		assert.strictEqual(userInfoPostAfterDisconnect.status, 401);

		// Scheme-less Authorization header with raw JWT must also fail closed after disconnect.
		const userInfoRawHeader = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: at2 },
			}),
		);
		assert.strictEqual(userInfoRawHeader.status, 401);

		// Reconnecting does not revive at2 at /oauth2/userinfo either.
		const reconnected = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid email mcp:read" });
		assert.strictEqual(reconnected.status, 200);
		const userInfoOldAfterReconnect = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${at2}` },
			}),
		);
		assert.strictEqual(userInfoOldAfterReconnect.status, 401);
	});

	it("preserves code grant binding on failed PKCE attempt and supports identity-only opaque tokens at /oauth2/userinfo", async () => {
		const { auth, userId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Identity Agent");

		// 1. A failed PKCE exchange must not spend the code grant binding before Better Auth validates PKCE.
		const pending = await obtainAuthorizationCode({ auth, cookie, clientId: client.client_id, scope: "openid email mcp:read" });
		const badPkce = await exchangeAuthorizationCode({ auth, clientId: client.client_id, code: pending.code, verifier: "wrong-verifier-value-012345678901234567890123" });
		assert.strictEqual(badPkce.status, 400);
		const goodPkce = await exchangeAuthorizationCode({ auth, clientId: client.client_id, code: pending.code, verifier: pending.verifier });
		assert.strictEqual(goodPkce.status, 200);

		// 2. Identity-only authorization (openid email, no resource -> opaque token) works at /oauth2/userinfo until disconnect.
		const verifier = "opaque_pkce_verifier_0123456789abcdefghijklmnopqrstuvwxyz";
		const challenge = createHash("sha256").update(verifier).digest("base64url");
		const authorizeUrl = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
		authorizeUrl.searchParams.set("response_type", "code");
		authorizeUrl.searchParams.set("client_id", client.client_id);
		authorizeUrl.searchParams.set("redirect_uri", "http://127.0.0.1:43210/callback");
		authorizeUrl.searchParams.set("scope", "openid email");
		authorizeUrl.searchParams.set("code_challenge", challenge);
		authorizeUrl.searchParams.set("code_challenge_method", "S256");
		const authRes = await auth.handler(new Request(authorizeUrl, { method: "GET", headers: { Cookie: cookie, Host: "chat.acme.test" } }));
		assert.strictEqual(authRes.status, 302);
		const loc = authRes.headers.get("location") ?? "";
		const code = new URL(loc).searchParams.get("code") ?? "";
		assert.isAbove(code.length, 0);

		const tokenRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "chat.acme.test" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code,
					redirect_uri: "http://127.0.0.1:43210/callback",
					code_verifier: verifier,
				}),
			}),
		);
		assert.strictEqual(tokenRes.status, 200);
		const opaqueToken = ((await tokenRes.json()) as { access_token?: string }).access_token ?? "";
		assert.isAbove(opaqueToken.length, 0);
		assert.notStrictEqual(opaqueToken.split(".").length, 3);

		const userInfoOk = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${opaqueToken}` },
			}),
		);
		assert.strictEqual(userInfoOk.status, 200);
		assert.strictEqual(((await userInfoOk.json()) as { email?: string }).email, "boss@acme.test");

		const active = (await listUserConsents(mcpAuth, userId)).at(0);
		if (active === undefined) return assert.fail("expected consent");
		// Simulate an in-flight disconnect + reconnect where the old opaque token row wasn't deleted (only consent changed to C2):
		// strict grant-generation binding MUST still reject the old opaque token at /oauth2/userinfo!
		const ctx = await auth.$context;
		await ctx.adapter.delete({ model: "oauthConsent", where: [{ field: "id", value: active.id }] });
		await ctx.adapter.create({
			model: "oauthConsent",
			data: { clientId: client.client_id, userId, scopes: ["openid", "email"], createdAt: new Date(), updatedAt: new Date() },
		});

		const userInfoRevoked = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${opaqueToken}` },
			}),
		);
		assert.strictEqual(userInfoRevoked.status, 401);
	});

	it("rejects banned users, ended sessions, malformed tokens at /oauth2/userinfo and handles consent lookup edge cases", async () => {
		const { auth, userId, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Guard Agent");

		// Invalid / empty OAuth queries and cross-user consent revocation fail safely.
		assert.isNull(await inspectOAuthQuery(mcpAuth, "", "client_id=x"));
		assert.isNull(await inspectOAuthQuery(mcpAuth, SECRET, ""));
		assert.isNull(await inspectOAuthQuery(mcpAuth, SECRET, "client_id=x&sig=invalid&exp=9999999999"));
		assert.isFalse(await revokeUserConsent(mcpAuth, "other-user", "missing-consent"));

		// Unknown opaque token and JWT missing grant_id are rejected at /oauth2/userinfo.
		const unknownOpaque = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: "Bearer unknown-opaque-token" },
			}),
		);
		assert.strictEqual(unknownOpaque.status, 401);

		const headerB64 = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "at+jwt" })).toString("base64url");
		const payloadB64 = Buffer.from(JSON.stringify({ sub: userId, azp: client.client_id, scope: "openid" })).toString("base64url");
		const noGrantJwt = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${headerB64}.${payloadB64}.sig` },
			}),
		);
		assert.strictEqual(noGrantJwt.status, 401);

		// Mint a non-offline JWT, verify /oauth2/userinfo works, then ban user -> 401, unban & delete session -> 401.
		const tokenRes = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid email mcp:read" });
		assert.strictEqual(tokenRes.status, 200);
		const jwt = tokenRes.body.access_token ?? "";
		assert.isAbove(jwt.length, 0);

		const ctx = await auth.$context;
		await ctx.adapter.update({ model: "user", where: [{ field: "id", value: userId }], update: { banned: true, banExpires: new Date(Date.now() + 60_000) } });
		const bannedRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${jwt}` },
			}),
		);
		assert.strictEqual(bannedRes.status, 401);

		// Unban with expired ban -> allowed again until session ends.
		await ctx.adapter.update({ model: "user", where: [{ field: "id", value: userId }], update: { banned: true, banExpires: new Date(Date.now() - 60_000) } });
		const unbannedRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${jwt}` },
			}),
		);
		assert.strictEqual(unbannedRes.status, 200);

		// Deleting the user's session immediately invalidates non-offline_access JWT at /oauth2/userinfo.
		const sessions = await ctx.adapter.findMany<{ id: string }>({ model: "session", where: [{ field: "userId", value: userId }] });
		for (const s of sessions) await ctx.adapter.delete({ model: "session", where: [{ field: "id", value: s.id }] });
		const endedSessionRes = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				method: "GET",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${jwt}` },
			}),
		);
		assert.strictEqual(endedSessionRes.status, 401);
	});

	it("accepts /mcp query-narrowing parameters (?read_only=true&toolsets=...) with a valid MCP Bearer token", async () => {
		const { auth, cookie } = await createTestOAuthProvider();
		const mcpAuth = auth as unknown as McpAuthInstance;
		const client = await registerClient(auth, "Narrowed Agent");
		const tokenRes = await authorizeAndConsent({ auth, cookie, clientId: client.client_id, scope: "openid mcp:read mcp:write" });
		assert.strictEqual(tokenRes.status, 200);
		const jwt = tokenRes.body.access_token ?? "";

		const narrowed = await verifyMcpRequest(
			mcpAuth,
			ORIGIN,
			new Request(`${RESOURCE}?read_only=true&toolsets=reports,skills`, {
				method: "POST",
				headers: { Host: "chat.acme.test", Authorization: `Bearer ${jwt}` },
			}),
			[MCP_READ_SCOPE],
		);
		assert.isTrue(narrowed.ok);
	});
});
