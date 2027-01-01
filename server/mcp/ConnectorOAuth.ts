import { randomBytes } from "node:crypto";
import {
	auth,
	type FetchLike,
	type OAuthClientMetadata,
	type OAuthClientProvider,
	type OAuthDiscoveryState,
	type StoredOAuthClientInformation,
	type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import { originOf } from "../hosts.ts";
import * as NetGuard from "../net/NetGuard.ts";
import type { UnreadableSecret } from "../secrets/Secrets.ts";
import { withPeer } from "../tracing/http.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import { tokenExpiry, type Connection, type Credentials, type SharedSignInTarget, type SignIn, type SignInSecret } from "./ConnectorStore.ts";
import { SITE_METADATA } from "./probe.ts";
import { ConnectorFailed, ConnectorProblem, NeedsSignIn, sdkFailure } from "./errors.ts";

/**
 * OAuth for connectors. @modelcontextprotocol/client runs the MCP OAuth 2.1 flow: it finds
 * the authorization server (RFC 9728, RFC 8414, OIDC), registers Ponder when needed
 * (RFC 7591), uses PKCE, binds issuer/discovery state across the redirect (RFC 9207,
 * SEP-2352), and stamps credentials with their issuer. This file keeps what the flow saves,
 * in mcp_connections and mcp_sign_ins.
 */
export const CALLBACK_PATH = "/oauth/mcp/callback";

/** The callback URL on a single host. */
const callbackUrl = (host: string) => `${originOf(host)}${CALLBACK_PATH}`;

/** Origin for client_uri: matches redirectUrl so web-client registration stays single-origin. */
function clientOrigin(redirectUrl: string, fallbackHost: string) {
	try {
		return new URL(redirectUrl).origin;
	} catch {
		return originOf(fallbackHost);
	}
}

/** True when a dynamic OAuth client was registered for a different callback host. */
function staleDynamicClient(credentials: Credentials, redirectUrl: string) {
	if (!credentials.clientIsDynamic || !credentials.client || !("redirect_uris" in credentials.client)) return false;
	const uris = credentials.client.redirect_uris;
	return Array.isArray(uris) && !uris.includes(redirectUrl);
}

/** Strips template-owned shared headers and pre-registered client so member rows hold only personal OAuth state. */
export function memberOnlyCredentials(credentials: Credentials): Credentials {
	return {
		...(credentials.tokens && { tokens: credentials.tokens }),
		...(credentials.frappeSiteResource && { frappeSiteResource: true }),
		...(credentials.discoveryState && { discoveryState: credentials.discoveryState }),
		...(credentials.clientIsDynamic && credentials.client ? { client: credentials.client, clientIsDynamic: true } : {}),
	};
}

const REFRESH_EARLY_MS = 60_000;

type Options = {
	redirectUrl: string;
	/** The OAuth state of a sign-in. Absent when a token is only refreshed. */
	state?: string;
	verifier?: string;
	/** The app name registered with the OAuth server (Branding.appName). */
	clientName?: string;
	/** Saves the credentials when they change outside a sign-in (a refresh, refused tokens). */
	persist?: (credentials: Credentials) => Promise<void>;
};

/** What the provider needs from the service, read when the service is built. */
type Edge = {
	/** The hosts Ponder answers on (PONDER_HOSTS). */
	hosts: ReadonlyArray<string>;
	now: () => number;
};

/** The SDK's OAuthClientProvider, on one connection's credentials. */
export class OAuthProvider implements OAuthClientProvider {
	authorizationUrl: URL | undefined;
	/** Silence SDK console warnings; Ponder logs through Effect. */
	readonly sdkLogger = {};

	constructor(
		readonly credentials: Credentials,
		private options: Options,
		private edge: Edge,
	) {}

	get redirectUrl() {
		return this.options.redirectUrl;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: this.options.clientName ?? Branding.DEFAULT_APP_NAME,
			client_uri: clientOrigin(this.options.redirectUrl, this.edge.hosts[0]!),
			// Register only the active callback: multi-URI DCR breaks Frappe (frappe/frappe#47654)
			// and mixes http loopback with https origins under application_type "web".
			redirect_uris: [this.options.redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}

	get verifier() {
		return this.options.verifier;
	}

	state() {
		return this.options.state ?? randomBytes(32).toString("base64url");
	}

	tokens() {
		return this.credentials.tokens;
	}

	async saveTokens(tokens: StoredOAuthTokens) {
		// expires_at: when the token expires, so a refresh can happen before a call fails.
		const expiresAt = typeof tokens.expires_in === "number" ? this.edge.now() + tokens.expires_in * 1000 : undefined;
		this.credentials.tokens = { ...tokens, ...(expiresAt && { expires_at: expiresAt }) } as StoredOAuthTokens;
		await this.options.persist?.(this.credentials);
	}

	redirectToAuthorization(url: URL) {
		this.authorizationUrl = url;
	}

	saveCodeVerifier(verifier: string) {
		this.options.verifier = verifier;
	}

	codeVerifier() {
		if (!this.options.verifier) throw new ConnectorProblem({ reason: "no-verifier" });
		return this.options.verifier;
	}

	clientInformation() {
		return this.credentials.client;
	}

	async saveClientInformation(client: StoredOAuthClientInformation) {
		// Stamping issuer onto a pre-registered app must not mark it dynamically registered.
		if (!this.credentials.client) this.credentials.clientIsDynamic = true;
		this.credentials.client = client;
		await this.options.persist?.(this.credentials);
	}

	discoveryState() {
		return this.credentials.discoveryState;
	}

	async saveDiscoveryState(state: OAuthDiscoveryState) {
		this.credentials.discoveryState = state;
		await this.options.persist?.(this.credentials);
	}

	async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
		if ((scope === "all" || scope === "client") && this.credentials.clientIsDynamic) delete this.credentials.client;
		if (scope === "all" || scope === "tokens") delete this.credentials.tokens;
		if (scope === "all" || scope === "discovery") delete this.credentials.discoveryState;
		if (scope !== "verifier") await this.options.persist?.(this.credentials);
	}
}

export type StartSignIn = {
	userId: string;
	origin: string;
	url: string;
	connectionId: string | null;
	credentials: Credentials;
	draft?: SignInSecret["draft"];
	shared?: SharedSignInTarget;
};

export type FinishSignIn = {
	userId: string;
	state: string;
	code: string;
	issuer?: string;
	/** The MCP server's URL for the sign-in: its draft's, or its connection's. Undefined when the connection is gone. */
	url: (signIn: SignIn) => Effect.Effect<string | undefined, SqlError>;
};

type SignInError = ConnectorProblem | ConnectorFailed | NeedsSignIn | SqlError | UnreadableSecret;

export type RefreshConnection = Pick<Connection, "id" | "url" | "auth" | "sharedConnectorId">;

export class ConnectorOAuth extends Context.Service<
	ConnectorOAuth,
	{
		/**
		 * Starts a sign-in: finds the authorization server, registers Ponder if needed, and
		 * returns the URL where the person signs in. The verifier and the hash of the state wait
		 * in mcp_sign_ins for 10 minutes. `origin` is the host the person uses, so the callback
		 * gets their session cookie.
		 */
		readonly startSignIn: (input: StartSignIn) => Effect.Effect<string, SignInError>;
		/** Ends a sign-in with the code from the callback. Gives the credentials with their tokens. */
		readonly finishSignIn: (
			input: FinishSignIn,
		) => Effect.Effect<{ connectionId: string | null; draft: SignInSecret["draft"]; shared: SignInSecret["shared"]; credentials: Credentials }, SignInError>;
		/** The provider for calls outside a sign-in: it saves refreshed or refused tokens to the connection. */
		readonly background: (connection: Pick<Connection, "id" | "sharedConnectorId">, credentials: Credentials) => OAuthProvider;
		/** A provider that saves nothing, on these credentials: for the first listing of a new connection's tools. */
		readonly unsaved: (credentials: Credentials, redirectUrl: string) => OAuthProvider;
		/**
		 * Credentials with a token that is good for at least another minute. Refreshes one
		 * connection one time at a time: two tool calls at once must not both use a refresh token
		 * that the server rotates. (One process runs Ponder, so a lock in memory is enough.)
		 */
		readonly freshCredentials: (connection: RefreshConnection, credentials: Credentials) => Effect.Effect<Credentials, NeedsSignIn | ConnectorProblem | ConnectorFailed>;
	}
>()("ponder/mcp/ConnectorOAuth") {}

/** Enforces https and public hosts on OAuth discovery/token endpoints before passing to NetGuard. */
export function guardedAuthFetch(guard: NetGuard.NetGuard["Service"], signal?: AbortSignal): FetchLike {
	return async (input, init) => {
		const url = new URL(typeof input === "string" ? input : input.toString());
		if (!guard.privateNetworksAllowed) {
			if (url.protocol !== "https:") throw new ConnectorProblem({ reason: "sign-in-not-https" });
			NetGuard.assertPublicHost(url);
		}
		const merged = signal ? (init?.signal ? AbortSignal.any([init.signal, signal]) : signal) : init?.signal;
		return guard.fetch(url, { ...init, ...(merged && { signal: merged }) });
	};
}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	const guard = yield* NetGuard.NetGuard;
	const store = yield* ConnectorStore.ConnectorStore;
	const clock = yield* Clock.Clock;
	const run = Effect.runPromiseWith(yield* Effect.context<never>());

	const edge: Edge = {
		hosts: config.hosts,
		now: () => clock.currentTimeMillisUnsafe(),
	};

	/**
	 * The SDK's auth(), through the guarded fetch. Interrupting it aborts its requests. Its
	 * HTTP requests are marked as MCP, and their host left out (tracing/http.ts).
	 */
	const authorize = (operation: "sign-in" | "refresh", provider: OAuthProvider, options: Omit<Parameters<typeof auth>[1], "fetchFn">) =>
		Effect.tryPromise({
			try: (signal) =>
				withPeer("mcp", () =>
					auth(provider, {
						...options,
						...(provider.credentials.frappeSiteResource && { resourceMetadataUrl: new URL(SITE_METADATA, options.serverUrl) }),
						fetchFn: guardedAuthFetch(guard, signal),
					}),
				),
			catch: sdkFailure(operation),
		});

	const startSignIn = Effect.fn("ConnectorOAuth.startSignIn")(function* (input: StartSignIn) {
		const state = randomBytes(32).toString("base64url");
		const redirectUrl = `${input.origin}${CALLBACK_PATH}`;
		const clientName = yield* Branding.currentAppName;
		// A new sign-in starts without tokens or stale discovery state, so the SDK asks for a new authorization.
		// If a dynamic client was registered on a different host, drop it so DCR registers this origin.
		const base = staleDynamicClient(input.credentials, redirectUrl) ? { ...input.credentials, client: undefined, clientIsDynamic: undefined } : input.credentials;
		const provider = new OAuthProvider({ ...base, tokens: undefined, discoveryState: undefined }, { redirectUrl, state, clientName }, edge);
		const result = yield* authorize("sign-in", provider, { serverUrl: input.url });
		if (result !== "REDIRECT" || !provider.authorizationUrl) return yield* new ConnectorProblem({ reason: "no-redirect" });
		yield* store.saveSignIn(
			state,
			input.userId,
			input.connectionId,
			{
				verifier: provider.verifier,
				redirectUrl,
				credentials: provider.credentials,
				draft: input.draft,
				shared: input.shared,
			},
			input.shared?.connectorId ?? null,
		);
		return provider.authorizationUrl.toString();
	});

	const finishSignIn = Effect.fn("ConnectorOAuth.finishSignIn")(function* (input: FinishSignIn) {
		const signIn = yield* store.takeSignIn(input.state, input.userId);
		if (Option.isNone(signIn)) return yield* new ConnectorProblem({ reason: "sign-in-expired" });
		const url = yield* input.url(signIn.value);
		if (!url) return yield* new ConnectorProblem({ reason: "removed-during-sign-in" });
		const { secret } = signIn.value;
		const clientName = yield* Branding.currentAppName;
		const provider = new OAuthProvider(secret.credentials, { redirectUrl: secret.redirectUrl, state: input.state, verifier: secret.verifier, clientName }, edge);
		yield* authorize("sign-in", provider, { serverUrl: url, authorizationCode: input.code, iss: input.issuer });
		if (!provider.credentials.tokens?.access_token) return yield* new ConnectorProblem({ reason: "no-token" });
		return { connectionId: signIn.value.connectionId, draft: secret.draft, shared: secret.shared, credentials: provider.credentials };
	});

	const background = (connection: Pick<Connection, "id" | "sharedConnectorId">, credentials: Credentials) =>
		new OAuthProvider(
			credentials,
			{
				redirectUrl: callbackUrl(config.hosts[0]!),
				persist: (changed) => {
					const signedOut = !changed.tokens?.access_token;
					const toSave = connection.sharedConnectorId ? memberOnlyCredentials(changed) : changed;
					return run(store.saveCredentials(connection.id, toSave, signedOut ? { status: "needs_sign_in", lastError: "The sign-in ended. Sign in again." } : undefined));
				},
			},
			edge,
		);

	const unsaved = (credentials: Credentials, redirectUrl: string) => new OAuthProvider(credentials, { redirectUrl }, edge);

	// The refreshes running now, one for each connection. They run in the service's scope, so a
	// call that stops waiting does not stop the refresh that another call waits for too.
	const refreshing = yield* FiberMap.make<string, Credentials, NeedsSignIn | ConnectorProblem | ConnectorFailed>();

	const refresh = Effect.fn("ConnectorOAuth.refresh")(function* (connection: RefreshConnection, credentials: Credentials) {
		const provider = background(connection, credentials);
		const result = yield* authorize("refresh", provider, { serverUrl: connection.url });
		if (result !== "AUTHORIZED" || !provider.credentials.tokens?.access_token) return yield* new NeedsSignIn();
		return provider.credentials;
	});

	const freshCredentials = Effect.fn("ConnectorOAuth.freshCredentials")(function* (connection: RefreshConnection, credentials: Credentials) {
		if (connection.auth !== "oauth") return credentials;
		if (!credentials.tokens?.access_token) return yield* new NeedsSignIn();
		const expiresAt = tokenExpiry(credentials);
		if (!expiresAt || expiresAt.getTime() - (yield* Clock.currentTimeMillis) > REFRESH_EARLY_MS) return credentials;
		if (!credentials.tokens.refresh_token) return yield* new NeedsSignIn();
		const running = yield* FiberMap.get(refreshing, connection.id);
		const fiber = Option.isSome(running) ? running.value : yield* FiberMap.run(refreshing, connection.id, refresh(connection, credentials));
		return yield* Fiber.join(fiber);
	});

	return ConnectorOAuth.of({ startSignIn, finishSignIn, background, unsaved, freshCredentials });
});

export const layer = Layer.effect(ConnectorOAuth, make);
