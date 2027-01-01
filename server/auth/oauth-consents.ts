import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { AuthContext } from "@better-auth/core";
import type { DpopReplayAuthContext } from "better-auth/oauth2";
import type { InspectedOAuthQuery, OAuthConsentSummary } from "./oauth-types.ts";

export type MinimalAdapter = {
	findOne: <T>(data: { model: string; where: { field: string; value: string }[] }) => Promise<T | null>;
	findMany: <T>(data: { model: string; where: { field: string; value: string }[] }) => Promise<T[]>;
	delete: (data: { model: string; where: { field: string; value: string }[] }) => Promise<void>;
	updateMany: (data: { model: string; where: { field: string; value: string }[]; update: Record<string, unknown> }) => Promise<number>;
};

export type McpAuthContext = Pick<AuthContext, "baseURL" | "getPlugin"> & {
	readonly adapter: MinimalAdapter;
	readonly internalAdapter: DpopReplayAuthContext["internalAdapter"];
	readonly secondaryStorage?: DpopReplayAuthContext["secondaryStorage"];
};

/** Minimal Better Auth instance surface needed by OAuth/MCP helpers. */
export type McpAuthInstance = {
	readonly $context: Promise<McpAuthContext>;
};

export type StoredConsent = {
	id: string;
	clientId: string;
	userId?: string | null;
	scopes: string[];
	createdAt?: Date | string;
	updatedAt?: Date | string;
};

type StoredClient = {
	clientId: string;
	name?: string | null;
	uri?: string | null;
};

function displayClientName(client: StoredClient | null | undefined, fallbackId: string): string {
	const name = client?.name;
	return name !== null && name !== undefined && name.trim().length > 0 ? name.trim() : fallbackId;
}

function toIso(value: Date | string | undefined): string {
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "string") return value;
	return new Date(0).toISOString();
}

export async function findActiveConsent(authContext: McpAuthContext, userId: string, clientId: string): Promise<StoredConsent | null> {
	return authContext.adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [
			{ field: "userId", value: userId },
			{ field: "clientId", value: clientId },
		],
	});
}

/** Validates a signed OAuth query string from /consent and loads its client metadata. */
export async function inspectOAuthQuery(auth: McpAuthInstance, secret: string, oauthQuery: string): Promise<InspectedOAuthQuery | null> {
	if (secret.length === 0 || oauthQuery.length === 0) return null;
	if (!(await verifyOAuthQueryParams(oauthQuery, secret).catch(() => false))) return null;

	const params = new URLSearchParams(oauthQuery);
	const clientId = params.get("client_id") ?? "";
	if (clientId.length === 0) return null;

	const authContext = await auth.$context;
	const client = await authContext.adapter.findOne<StoredClient>({
		model: "oauthClient",
		where: [{ field: "clientId", value: clientId }],
	});
	if (!client) return null;

	const rawScope = (params.get("scope") ?? "").trim();
	return {
		clientId: client.clientId,
		clientName: displayClientName(client, client.clientId),
		clientUri: client.uri ?? null,
		redirectUri: params.get("redirect_uri"),
		scopes: rawScope.length > 0 ? rawScope.split(/\s+/) : [],
		resources: params.getAll("resource"),
	};
}

/** Lists all connected OAuth apps for a user, newest first. */
export async function listUserConsents(auth: McpAuthInstance, userId: string): Promise<OAuthConsentSummary[]> {
	const authContext = await auth.$context;
	const consents = await authContext.adapter.findMany<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "userId", value: userId }],
	});
	const summaries = await Promise.all(
		consents.map(async (consent): Promise<OAuthConsentSummary> => {
			const client = await authContext.adapter.findOne<StoredClient>({
				model: "oauthClient",
				where: [{ field: "clientId", value: consent.clientId }],
			});
			return {
				id: consent.id,
				clientId: consent.clientId,
				clientName: displayClientName(client, consent.clientId),
				clientUri: client?.uri ?? null,
				scopes: consent.scopes,
				createdAt: toIso(consent.createdAt),
				updatedAt: toIso(consent.updatedAt),
			};
		}),
	);
	return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Revokes one consent and immediately revokes all associated refresh and access tokens. */
export async function revokeUserConsent(auth: McpAuthInstance, userId: string, consentId: string): Promise<boolean> {
	const authContext = await auth.$context;
	const consent = await authContext.adapter.findOne<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "id", value: consentId }],
	});
	if (!consent || consent.userId !== userId) return false;
	const now = new Date();
	await authContext.adapter.delete({
		model: "oauthConsent",
		where: [{ field: "id", value: consentId }],
	});
	await revokeTokensWhere(
		authContext,
		[
			{ field: "userId", value: userId },
			{ field: "clientId", value: consent.clientId },
		],
		now,
	);
	return true;
}

/**
 * Revokes every OAuth consent, refresh token, and access token for a user (on ban or forced sign-out).
 * Deleting consent rows invalidates all issued JWTs immediately and prevents reconnect/unban replay.
 */
export async function revokeAllUserOAuthTokens(auth: McpAuthInstance, userId: string): Promise<void> {
	const authContext = await auth.$context;
	const consents = await authContext.adapter.findMany<StoredConsent>({
		model: "oauthConsent",
		where: [{ field: "userId", value: userId }],
	});
	for (const consent of consents) {
		await authContext.adapter.delete({
			model: "oauthConsent",
			where: [{ field: "id", value: consent.id }],
		});
	}
	await revokeTokensWhere(authContext, [{ field: "userId", value: userId }], new Date());
}

async function revokeTokensWhere(authContext: McpAuthContext, where: { field: string; value: string }[], revokedAt: Date): Promise<void> {
	await authContext.adapter.updateMany({ model: "oauthRefreshToken", where, update: { revoked: revokedAt } });
	await authContext.adapter.updateMany({ model: "oauthAccessToken", where, update: { revoked: revokedAt } });
}
