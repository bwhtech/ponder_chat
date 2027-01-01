/** Signed-in Better Auth user shape carried on Hono's `SignedInEnv`. */
export type SignedIn = {
	id: string;
	createdAt: Date;
	updatedAt: Date;
	email: string;
	emailVerified: boolean;
	name: string;
	image?: string | null | undefined;
	banned: boolean | null | undefined;
	role?: string | null | undefined;
	banReason?: string | null | undefined;
	banExpires?: Date | null | undefined;
};

/** Verified MCP OAuth 2.1 access token claims + active consent metadata. */
export type VerifiedMcpToken = {
	readonly userId: string;
	readonly clientId: string;
	readonly scopes: ReadonlySet<string>;
	readonly token: string;
	readonly expiresAt?: number;
};

export type VerifyMcpResult = { readonly ok: true; readonly claims: VerifiedMcpToken } | { readonly ok: false; readonly response: Response };

/** Validated OAuth authorization query + client metadata for the consent screen. */
export type InspectedOAuthQuery = {
	readonly clientId: string;
	readonly clientName: string;
	readonly clientUri: string | null;
	readonly redirectUri: string | null;
	readonly scopes: string[];
	readonly resources: string[];
};

/** One connected OAuth app shown in Settings -> Account -> Connected apps. */
export type OAuthConsentSummary = {
	readonly id: string;
	readonly clientId: string;
	readonly clientName: string;
	readonly clientUri: string | null;
	readonly scopes: string[];
	readonly createdAt: string;
	readonly updatedAt: string;
};
