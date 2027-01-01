import { CONSENT_PATH } from "../shared/mcp-auth";
import { client, unwrap, type Answer } from "./api";

export type ConsentInfo = Answer<(typeof client.api.oauth)["consent-info"]["$get"]>;
export type ConnectedApp = Answer<typeof client.api.oauth.consents.$get>["consents"][number];

const SIGNED_QUERY_PARAM_NAME = "ba_param";

/** True when the current URL carries Better Auth's signed OAuth authorization query. */
export function hasOAuthSignInQuery(search = location.search): boolean {
	const params = new URLSearchParams(search);
	return params.has("client_id") && params.has("sig") && params.has("exp");
}

/**
 * Extracts only Better Auth's signed OAuth query parameters (`sig`, `ba_param`, and every
 * parameter named in `ba_param`) from the current page query string.
 */
export function buildSignedOAuthQuery(search = location.search): string | undefined {
	const params = new URLSearchParams(search);
	if (!params.has("sig")) return undefined;
	const signedNames = params.getAll(SIGNED_QUERY_PARAM_NAME);
	if (signedNames.length === 0) return undefined;
	const allowed = new Set(signedNames);
	const signed = new URLSearchParams();
	params.forEach((value, key) => {
		if (key === "sig" || key === SIGNED_QUERY_PARAM_NAME || allowed.has(key)) signed.append(key, value);
	});
	return signed.toString();
}

/** Extracts the OAuth query string for /consent, stripping any unsigned extra parameters. */
export function extractConsentQuery(search = location.search): string {
	const signed = buildSignedOAuthQuery(search);
	if (signed !== undefined) return signed;
	return search.startsWith("?") ? search.slice(1) : search;
}

function attachFormOAuthQuery(ctx: { body?: unknown }, oauthQuery: string): void {
	const isParams = ctx.body instanceof URLSearchParams;
	const raw = ctx.body instanceof URLSearchParams || typeof ctx.body === "string" ? ctx.body : "";
	const params = new URLSearchParams(raw);
	if (params.get("oauth_query") !== null && params.get("oauth_query") !== "") return;
	params.set("oauth_query", oauthQuery);
	ctx.body = isParams ? params : params.toString();
}

async function attachJsonOAuthQuery(ctx: { headers: Headers; body?: unknown }, oauthQuery: string, mediaType: string | undefined): Promise<void> {
	const parsed: unknown = await new Response(typeof ctx.body === "string" ? ctx.body : "{}").json().catch(() => null);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
	const record = parsed as Record<string, unknown>;
	if (typeof record.oauth_query === "string" && record.oauth_query.length > 0) return;
	if (mediaType === undefined || mediaType === "") ctx.headers.set("content-type", "application/json");
	ctx.body = JSON.stringify({ ...record, oauth_query: oauthQuery });
}

async function attachOAuthQuery(ctx: { headers: Headers; body?: unknown }, oauthQuery: string): Promise<void> {
	const isParams = ctx.body instanceof URLSearchParams;
	if (ctx.body !== undefined && ctx.body !== null && typeof ctx.body !== "string" && !isParams) return;
	const mediaType = ctx.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (isParams || mediaType === "application/x-www-form-urlencoded") {
		attachFormOAuthQuery(ctx, oauthQuery);
		return;
	}
	if (mediaType !== undefined && mediaType !== "" && mediaType !== "application/json") return;
	await attachJsonOAuthQuery(ctx, oauthQuery, mediaType);
}

/**
 * Browser-only Better Auth client plugin that forwards signed `oauth_query` on sign-in POSTs
 * without pulling `@better-auth/oauth-provider`'s server plugin types into the browser graph.
 */
export function oauthQueryClientPlugin() {
	return {
		id: "oauth-provider-client",
		fetchPlugins: [
			{
				id: "oauth-provider-signin",
				name: "oauth-provider-signin",
				description: "Adds the current page query to oauth requests",
				hooks: {
					async onRequest(ctx: { method: string; headers: Headers; body?: unknown }) {
						if (ctx.method === "GET" || ctx.method === "DELETE") return;
						if (typeof window === "undefined") return;
						const oauthQuery = buildSignedOAuthQuery(window.location.search);
						if (oauthQuery === undefined || oauthQuery === "") return;
						await attachOAuthQuery(ctx, oauthQuery);
					},
				},
			},
		],
	};
}

/** True when the browser is on the OAuth consent route (/consent). */
export function isConsentPage(pathname = location.pathname): boolean {
	return pathname === CONSENT_PATH;
}

/** Loads verified client metadata, requested scopes, and live principal access for /consent. */
export function loadConsentInfo(oauthQuery: string): Promise<ConsentInfo> {
	return unwrap(client.api.oauth["consent-info"].$get({ query: { oauth_query: oauthQuery } }), "Could not load this authorization request.");
}

/** Submits the user's allow/deny decision to Better Auth's /api/auth/oauth2/consent endpoint. */
export async function submitConsent(input: { accept: boolean; scope?: string; oauthQuery: string }): Promise<string> {
	const response = await fetch("/api/auth/oauth2/consent", {
		method: "POST",
		credentials: "same-origin",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			accept: input.accept,
			...(input.scope !== undefined && { scope: input.scope }),
			oauth_query: input.oauthQuery,
		}),
	});
	const raw: unknown = await response.json().catch(() => null);
	const data = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	const str = (key: string) => (typeof data[key] === "string" && data[key].length > 0 ? data[key] : undefined);
	if (!response.ok) {
		throw new Error(str("error_description") ?? str("message") ?? str("error") ?? `Authorization failed (${response.status}).`);
	}
	const url = str("url");
	if (url === undefined) {
		throw new Error("The server did not return a redirect address.");
	}
	return url;
}

/** Lists all connected OAuth apps for the signed-in user. */
export async function listConnectedApps(): Promise<ConnectedApp[]> {
	const data = await unwrap(client.api.oauth.consents.$get(), "Could not load connected apps.");
	return data.consents;
}

/** Revokes a connected OAuth app consent and all its active tokens immediately. */
export async function disconnectApp(id: string): Promise<void> {
	await unwrap(client.api.oauth.consents[":id"].$delete({ param: { id } }), "Could not disconnect this app.");
}
