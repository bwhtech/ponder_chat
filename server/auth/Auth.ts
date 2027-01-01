import * as PgClient from "@effect/sql-pg/PgClient";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, isAPIError, sensitiveSessionMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { admin } from "better-auth/plugins/admin";
import { defaultRoles } from "better-auth/plugins/admin/access";
import { emailOTP } from "better-auth/plugins/email-otp";
import { magicLink } from "better-auth/plugins/magic-link";
import { z } from "zod";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { SqlError } from "effect/sql/SqlError";
import { Pool } from "pg";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as Mailer from "../email/Mailer.ts";
import { isLocalHost } from "../hosts.ts";
import { roleFrom } from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import { joinInvitedTeams } from "../teams/joins.ts";
import { joinInvitedWorkspaces } from "../workspaces/invites.ts";
import * as AdminAuthEvents from "./AdminAuthEvents.ts";
import { installAdminModerationTriggers, revokeUserSessionsInDb } from "./admin-users.ts";
import { emailOf, MICROSOFT, refusal, type MicrosoftProvider } from "./microsoft.ts";
import {
	DISABLED_OAUTH_PATHS,
	inspectOAuthQuery,
	isOAuthPath,
	listUserConsents,
	mcpAuthPlugins,
	protectedResourceMetadataResponse,
	revokeAllUserOAuthTokens,
	revokeUserConsent,
	rewriteWellKnownRequest,
	verifyMcpRequest,
} from "./oauth-mcp.ts";
import type { InspectedOAuthQuery, OAuthConsentSummary, VerifyMcpResult } from "./oauth-types.ts";
import { SessionCache, sessionKey } from "./session-cache.ts";
import * as SignInProviders from "./SignInProviders.ts";

export type { InspectedOAuthQuery, OAuthConsentSummary, SignedIn, VerifiedMcpToken, VerifyMcpResult } from "./oauth-types.ts";

/**
 * Sign-in: Better Auth with no passwords. One email holds a link and a 6-digit code, and
 * either one signs the person in. The code is there because mail scanners (such as
 * Microsoft Safe Links) can open a link before the person does, which uses it up.
 * People, sessions, links and codes live in Ponder's Postgres. A session is a cookie on
 * Ponder's own domain, cached in the cookie for five minutes so most requests skip the
 * session lookup.
 *
 * An organisation's people can also sign in with Microsoft, once an admin sets it up on
 * /admin (microsoft.ts, SignInProviders.ts). Then the admin can turn sign-in by email off. Better Auth's own Microsoft provider does the
 * OAuth work. Better Auth takes its providers when it is made, so it is made again after
 * the settings change. Its pool stays.
 *
 * The admin plugin gives each person a role ("user" or "admin", see people/Accounts.ts) and
 * refuses a new session to a banned person, by link, by code or with Microsoft.
 *
 * BETTER_AUTH_SECRET signs the cookies. PONDER_HOSTS lists the hosts Ponder answers on
 * (comma-separated, such as "chat.example.org"); links in emails use the host the
 * person signed in from.
 *
 * Better Auth is a library with its own pool (5 connections), and it calls Ponder back
 * from outside Effect (its hooks, and the emails it asks for). Those callbacks run on
 * the services of this layer, the runtime's. It is made on first use, not when the
 * runtime is built: a script or a check that never signs anyone in does not open its
 * pool or check its tables. Its pool closes with the runtime.
 */

/**
 * Better Auth refused an endpoint call, such as "You cannot ban yourself": its status and
 * its own message, which the admin pages show. Better Auth's messages are fixed texts
 * that name no person.
 */
export class AuthRefused extends Schema.TaggedError<AuthRefused>()("AuthRefused", {
	status: Schema.Number,
	reason: Schema.String,
}) {
	override get message() {
		return this.reason;
	}
}

const SIGN_IN_EXPIRES_IN = 15 * 60;
/**
 * Where a sign-in with Microsoft that failed before Better Auth read its state goes: the sign-in
 * page, which shows a fixed sentence for the error's code (web/SignIn.vue). The same address
 * as the page gives for the failures after that (web/account.ts).
 */
const MICROSOFT_FAILED = "/?sign-in=failed&with=microsoft";

/** What an auth invalidation listener receives when a session or user changes. */
export type AuthInvalidation =
	{ readonly kind: "all" } | { readonly kind: "user"; readonly userId: string } | { readonly kind: "session"; readonly sessionId: string; readonly userId?: string };

/** What Better Auth calls back, run on the runtime's services. */
type Callbacks = {
	readonly isAllowed: (email: string) => Promise<boolean>;
	readonly applyInvite: (user: { id: string; email: string }) => Promise<void>;
	/** Whether the person has an account of this provider linked already. */
	readonly hasProviderAccount: (userId: string, providerId: string) => Promise<boolean>;
	/** Atomically deletes all sessions and revokes all OAuth grants for a user in one Postgres transaction. */
	readonly revokeUserSessionsAtomic: (userId: string) => Promise<readonly string[]>;
	/** Live white-label app name for auth error messages. */
	readonly getAppName: () => Promise<string>;
	/** Whether Microsoft's settings of `revision` are the ones saved now (SignInProviders.isSaved). */
	readonly isSavedMicrosoft: (revision: number) => Promise<boolean>;
	/** Notes that the person signed in with Microsoft, on the settings of `revision` (SignInProviders.signedIn). */
	readonly signedInWithMicrosoft: (userId: string, revision: number) => Promise<void>;
	readonly lookupSessionByToken: (token: string) => Promise<{ id: string; userId: string } | null>;
	readonly beforeCall: (ctx: AdminAuthEvents.HookContext) => Promise<void>;
	readonly afterCall: (ctx: AdminAuthEvents.HookContext) => Promise<void>;
	readonly forgetCookie: (key: string, notify?: boolean) => void;
	readonly forgetSession: (sessionId: string, userId?: string) => void;
	readonly forgetUser: (userId: string) => void;
	readonly forgetAllSessions: () => void;
	readonly send: (email: Mailer.Email) => Promise<void>;
	readonly log: (line: string) => Promise<void>;
};

/**
 * Microsoft sign-in, when an admin turned it on, where Microsoft's endpoints are
 * (PONDER_MICROSOFT_AUTHORITY), and whether sign-in by email is on (SignInProviders.ts).
 */
type Providers = { readonly microsoft: Option.Option<MicrosoftProvider>; readonly authority: string | undefined; readonly email: boolean };

/** Sign-in by email: what is off while an admin has it off. A link sent before then no longer works either. */
const EMAIL_SIGN_IN_PATHS = ["/sign-in/magic-link", "/magic-link/verify", "/email-otp/send-verification-otp", "/sign-in/email-otp"];

/** Auth routes that only read state and never invalidate any session. */
const READ_ONLY_PATHS = new Set(["/get-session", "/list-sessions", "/admin/get-user", "/admin/list-users", "/admin/list-user-sessions", "/admin/has-permission", "/ok", "/error"]);

/** Sign-in routes create or start a session without affecting other users' cached sessions. */
const SIGN_IN_PATHS = new Set(["/sign-in/magic-link", "/magic-link/verify", "/email-otp/send-verification-otp", "/sign-in/email-otp", "/sign-in/social", "/callback/:id"]);

/** Admin mutations whose request body identifies the target `userId`. */
const ADMIN_USER_PATHS = new Set(["/admin/ban-user", "/admin/unban-user", "/admin/set-role", "/admin/update-user", "/admin/revoke-user-sessions", "/admin/remove-user"]);

/** Self-service mutations affecting the currently signed-in user. */
const SELF_USER_PATHS = new Set(["/revoke-sessions", "/revoke-other-sessions", "/revoke-session", "/update-user", "/delete-user"]);

/** Null-prototype role map so inherited Object.prototype keys (e.g. "toString") never pass Better Auth's role check. */
const ADMIN_ROLES = { ...defaultRoles };
Object.setPrototypeOf(ADMIN_ROLES, null);

function build(pool: Pool, hosts: ReadonlyArray<string>, secret: string | undefined, appName: string, providers: Providers, run: Callbacks) {
	const microsoft = Option.getOrUndefined(providers.microsoft);
	const revokedTargets = new WeakMap<object, { id: string; userId: string } | null>();
	const auth = betterAuth({
		appName,
		secret,
		database: pool,
		baseURL: { allowedHosts: [...hosts] },
		trustedOrigins: trustedOrigins(hosts),
		// Tailscale Serve, Caddy and the Cloudflare Worker in front pass on the host the person used.
		// Cloudflare names the visitor in cf-connecting-ip; Caddy's x-forwarded-for holds Cloudflare's address.
		// Better Auth turns its origin checks off under a test runner. On always, so the tests run what production runs.
		advanced: { trustedProxyHeaders: true, ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] }, disableOriginCheck: false },
		// Better Auth limits only in production by default. On always, with tighter limits on
		// what sends an email or checks a code, per address.
		rateLimit: {
			enabled: true,
			window: 60,
			max: 100,
			customRules: {
				"/sign-in/magic-link": { window: 10 * 60, max: 20 },
				"/email-otp/send-verification-otp": { window: 10 * 60, max: 20 },
				"/sign-in/email-otp": { window: 10 * 60, max: 20 },
				"/magic-link/verify": { window: 10 * 60, max: 20 },
				// Better Auth lets an address start 3 sign-ins in 10 seconds. A whole office shares one address,
				// and a start with Microsoft sends no email and checks no code: the general limit is enough.
				"/sign-in/social": { window: 60, max: 100 },
			},
		},
		// Sign in with Microsoft (microsoft.ts). Off until an admin sets it up: Better Auth then has no such provider.
		socialProviders: {
			microsoft: {
				enabled: microsoft !== undefined,
				clientId: microsoft?.clientId ?? "",
				clientSecret: microsoft?.clientSecret,
				// The tenant's own endpoints, which sign in only that tenant's accounts. The token's tenant is checked too (validateUserInfo below).
				tenantId: microsoft?.tenantId,
				authority: providers.authority,
				// Only who the person is. The defaults also ask for the profile photo, and for a refresh token.
				disableDefaultScope: true,
				scope: ["openid", "profile", "email"],
				disableProfilePhoto: true,
				// The page signs in by redirect only: it never posts an id_token.
				disableIdTokenSignIn: true,
				// Lets the person choose the account, on a browser that is signed in to several.
				prompt: "select_account",
				// An Entra token has no "email_verified". The tenant is the organisation's own (above) and
				// the email is of its domains (validateUserInfo below), so its directory is trusted for it.
				mapProfileToUser: (profile) => {
					const email = emailOf({ email: profile.email, preferred_username: profile.preferred_username });
					return email ? { email, emailVerified: true } : {};
				},
			},
		},
		// A failed sign-in with Microsoft comes back to the sign-in page, not to Better Auth's own error page.
		onAPIError: { errorURL: MICROSOFT_FAILED },
		user: {
			modelName: "users",
			// Runs before an account is made or linked for a provider's sign-in, and at each later
			// sign-in with it: the tenant and the organisation's domains (microsoft.ts). Not for links and codes.
			validateUserInfo: ({ user, source }) => {
				if (source.method !== "oauth") return;
				if (!microsoft || source.oauth?.providerId !== MICROSOFT) return { error: "PROVIDER_UNAVAILABLE" };
				const error = refusal(source.oauth.profile ?? {}, user.email ?? undefined, microsoft);
				return error && { error };
			},
		},
		// The provider's tokens are not kept: Ponder only asks Microsoft who the person is.
		account: { modelName: "accounts", updateAccountOnSignIn: false },
		verification: { modelName: "verifications" },
		session: {
			modelName: "sessions",
			expiresIn: 30 * 24 * 60 * 60,
			cookieCache: { enabled: true, maxAge: 5 * 60 },
		},
		// Invite-only (people/Invites.ts): no account for an email that was not invited. Throwing, not
		// returning false, gives a clean error: the email-OTP plugin would crash on no user.
		// A new account gets the daily limit its invite set, and joins the teams that invited it.
		databaseHooks: {
			user: {
				create: {
					before: async (user, ctx) => {
						// Set to "everyone", Microsoft sign-in needs no invite: the tenant and the domains are checked (validateUserInfo).
						if (microsoft?.signUps === "everyone" && callbackProvider(ctx) === MICROSOFT) return;
						if (!(await run.isAllowed(user.email))) {
							throw new APIError("FORBIDDEN", { code: "NOT_INVITED", message: `This email is not invited to ${await run.getAppName()}.` });
						}
					},
					after: async (user) => run.applyInvite(user),
				},
				update: {
					after: async (user) => {
						if (typeof user.id === "string") run.forgetUser(user.id);
					},
				},
			},
			// A sign-in with Microsoft shows its settings work: then an admin can turn sign-in by email off (SignInProviders.ts).
			session: {
				create: {
					after: async (session, ctx) => {
						// The revision of the settings this Better Auth was made with: the ones the sign-in ran on.
						if (microsoft && callbackProvider(ctx) === MICROSOFT) await run.signedInWithMicrosoft(session.userId, microsoft.revision);
					},
				},
				delete: {
					after: async (session) => {
						if (typeof session.id === "string") run.forgetSession(session.id, typeof session.userId === "string" ? session.userId : undefined);
					},
				},
			},
			account: {
				create: {
					before: async (account) => {
						// A sign-in that started before an admin saved other settings, such as another tenant, links
						// nothing: the save removed the old tenant's links, and this one would stay. The person signs in again.
						if (account.providerId === MICROSOFT && (!microsoft || !(await run.isSavedMicrosoft(microsoft.revision))))
							throw new APIError("CONFLICT", { code: "SETTINGS_CHANGED", message: "The sign-in settings changed. Try again." });
						// One Microsoft account for a Ponder account. A second one that shows the same email is not
						// the person who signed in first, however the email checks out (frappe/frappe#42500).
						if (await run.hasProviderAccount(account.userId, account.providerId)) {
							throw new APIError("FORBIDDEN", {
								code: "LINKED_TO_ANOTHER_ACCOUNT",
								message: `This ${await run.getAppName()} account is linked to another Microsoft account.`,
							});
						}
						return { data: { ...account, accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null, scope: null } };
					},
				},
			},
		},
		// Admin endpoints that change something go to the admin activity log (AdminAuthEvents.ts).
		//
		// A link refused after its check, such as for a banned person, would show the error as
		// JSON. Send them back to the sign-in page with its code instead. (Success is a 302,
		// also an APIError.) A Response, not ctx.redirect: that would keep the 403 status.
		hooks: {
			// Ponder uses codes only to sign in. A code of another type gets the usual answer, but
			// none is stored: a stored one would show, when it is checked, that the email has an account.
			before: createAuthMiddleware(async (ctx) => {
				if (ctx.path === "/email-otp/send-verification-otp" && codeType(ctx.body) !== "sign-in") return ctx.json({ success: true });
				if (ctx.path === "/admin/revoke-user-session") {
					const token = bodyString(ctx.body, "sessionToken");
					revokedTargets.set(ctx.context, token ? await run.lookupSessionByToken(token) : null);
				}
				if (ctx.path === "/admin/update-user" && hasDisallowedUserUpdateField(ctx.body)) {
					throw new APIError("BAD_REQUEST", {
						code: "FORBIDDEN_FIELD",
						message: "Only profile fields may be updated here; use dedicated endpoints for role and ban changes.",
					});
				}
				await run.beforeCall(ctx);
			}),
			after: createAuthMiddleware(async (ctx) => {
				evictAfterAuth(ctx, revokedTargets.get(ctx.context) ?? null, run);
				await run.afterCall(ctx);
				const returned = ctx.context.returned;
				if (ctx.path !== "/magic-link/verify" || !isAPIError(returned) || returned.statusCode < 400) return;
				const code = encodeURIComponent(String(returned.body?.code ?? "failed"));
				return new Response(null, { status: 302, headers: { Location: `/?sign-in=failed&error=${code}` } });
			}),
		},
		// There are no passwords, so the email-OTP routes for passwords and email changes stay off.
		disabledPaths: [
			// The page checks a code only by signing in with it. This route counts wrong codes
			// from a stale read, so parallel requests could guess far more than three times.
			"/email-otp/check-verification-otp",
			"/email-otp/request-password-reset",
			"/email-otp/reset-password",
			"/forget-password/email-otp",
			"/email-otp/request-email-change",
			"/email-otp/change-email",
			"/email-otp/verify-email",
			// Admins see usage, not chats, so impersonation is off. But an admin can change a person's
			// email (update-user), and then sign in with the new address. Each change is recorded in
			// the admin activity log and emailed to the old address (AdminAuthEvents.ts). People
			// join by invite and are banned rather than deleted, and there are no passwords to set.
			"/admin/impersonate-user",
			"/admin/create-user",
			"/admin/remove-user",
			"/admin/set-user-password",
			// A person signs in with Microsoft or not: nobody links or unlinks an account by hand,
			// and Ponder keeps no provider tokens to read or refresh.
			"/link-social",
			"/unlink-account",
			"/refresh-token",
			"/get-access-token",
			"/account-info",
			// Disabled when pairing jwt() + oauthProvider() so standalone session->JWT minting stays off.
			"/token",
			// Unused Better Auth OAuth CRUD/mutation endpoints stay off; /api/oauth/* owns consent review & revocation.
			...DISABLED_OAUTH_PATHS,
			...(providers.email ? [] : EMAIL_SIGN_IN_PATHS),
		],
		plugins: [
			magicLink({
				expiresIn: SIGN_IN_EXPIRES_IN,
				// Only invited emails get a link and code. The page looks the same either way.
				sendMagicLink: async ({ email, url }, ctx) => {
					if (!(await run.isAllowed(email))) return run.log(`sign-in: ${email} is not invited; no email sent`);
					await run.send(Mailer.signInEmail(email, await signInCode(email, ctx?.headers), url));
				},
			}),
			emailOTP({
				expiresIn: SIGN_IN_EXPIRES_IN,
				// The page gets its code with the link (above). This sends a code alone, when one is asked for directly.
				sendVerificationOTP: async ({ email, otp, type }) => {
					if (type !== "sign-in") return run.log(`sign-in: no ${type} code is sent`);
					if (!(await run.isAllowed(email))) return run.log(`sign-in: ${email} is not invited; no code sent`);
					await run.send(Mailer.signInEmail(email, otp));
				},
			}),
			admin({ roles: ADMIN_ROLES, bannedUserMessage: "This account is blocked. Ask the person who invited you." }),
			atomicRevokeSessionsPlugin(run),
			...mcpAuthPlugins(hosts),
		],
	});

	/**
	 * A new sign-in code for the email. Only the newest code works; it expires with the link.
	 * Better Auth finds its base URL from the request's host, so the headers go along.
	 */
	async function signInCode(email: string, headers?: Headers): Promise<string> {
		return auth.api.createVerificationOTP({ body: { email, type: "sign-in" }, headers });
	}

	return auth;
}

type BetterAuth = ReturnType<typeof build>;
/** Better Auth's endpoints, to call from the server (auth.api). */
export type AuthApi = BetterAuth["api"];
/** A signed-in person's session and user, as Better Auth's getSession gives them. */
export type Session = NonNullable<Awaited<ReturnType<AuthApi["getSession"]>>>;

export class Auth extends Context.Service<
	Auth,
	{
		/** Better Auth's tables, migrated by Better Auth itself, and the columns and index Ponder adds. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** /api/auth/*: Better Auth answers. */
		readonly handler: (request: Request) => Effect.Effect<Response>;
		/**
		 * The signed-in person's session, or none: the same answer as auth.api.getSession,
		 * kept in memory for a minute (session-cache.ts).
		 */
		readonly session: (headers: Headers) => Effect.Effect<Option.Option<Session>>;
		/** auth.api.getSession itself, read from the database each time. */
		readonly getSession: (headers: Headers) => Effect.Effect<Option.Option<Session>>;
		/** Calls one of Better Auth's endpoints. A refusal (its APIError) is AuthRefused; anything else is a defect. */
		readonly call: <A>(endpoint: (api: AuthApi) => Promise<A>) => Effect.Effect<A, AuthRefused>;
		/** Serves /.well-known/oauth-protected-resource*, /.well-known/oauth-authorization-server*, and openid-configuration. */
		readonly oauthMetadata: (request: Request) => Effect.Effect<Response>;
		/** Verifies an incoming MCP OAuth 2.1 Bearer/DPoP access token and confirms active consent. */
		readonly verifyMcpRequest: (request: Request, requiredScopes?: readonly string[]) => Effect.Effect<VerifyMcpResult>;
		/** Validates a signed OAuth query from /consent and loads its client metadata. */
		readonly inspectOAuthQuery: (oauthQuery: string) => Effect.Effect<Option.Option<InspectedOAuthQuery>>;
		/** Lists the user's connected OAuth apps. */
		readonly listOAuthConsents: (userId: string) => Effect.Effect<OAuthConsentSummary[]>;
		/** Revokes a connected OAuth app consent and all its issued tokens. */
		readonly revokeOAuthConsent: (userId: string, consentId: string) => Effect.Effect<boolean>;
		/** Revokes all OAuth tokens and consents for a user (used on ban and forced sign-out). */
		readonly revokeUserOAuthTokens: (userId: string) => Effect.Effect<void>;
		/** Evicts one cached session and notifies invalidation listeners (back-channel logout). */
		readonly forgetSession: (sessionId: string, userId?: string) => Effect.Effect<void>;
		/** Evicts cached sessions for a user and notifies invalidation listeners. */
		readonly forgetUser: (userId: string) => Effect.Effect<void>;
		/** Subscribes to targeted session/user invalidations (sign-out, revoke, ban, user change, provider reload). */
		readonly onInvalidate?: (listener: (event: AuthInvalidation) => void) => () => void;
	}
>()("ponder/auth/Auth") {}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	const sql = yield* PgClient.PgClient;
	const branding = yield* Branding.Branding;
	const invites = yield* Invites.Invites;
	const signInProviders = yield* SignInProviders.SignInProviders;
	const mailer = yield* Mailer.Mailer;
	const adminAuthEvents = yield* AdminAuthEvents.AdminAuthEvents;
	const adminEvents = yield* AdminEvents.AdminEvents;
	const scope = yield* Effect.scope;
	// Better Auth calls back from outside Effect: the callbacks run on this layer's services
	// (the runtime's pool, logger and tracer). A failure rejects, and Better Auth answers it as before.
	const run = Effect.runPromiseWith(yield* Effect.context<never>());
	const sessions = new SessionCache<Session>((found) => ({ userId: found.user.id, sessionId: found.session.id }));
	const invalidationListeners = new Set<(event: AuthInvalidation) => void>();

	const emitInvalidation = (event: AuthInvalidation) => {
		for (const listener of invalidationListeners) listener(event);
	};

	const forgetAllSessions = () => {
		sessions.clear();
		emitInvalidation({ kind: "all" });
	};

	const callbacks: Callbacks = {
		isAllowed: (email) => run(invites.isAllowed(email)),
		// The limit from the invite, and the teams and workspaces that invited the email.
		applyInvite: (user) =>
			run(invites.applyInvite(user).pipe(Effect.andThen(joinInvitedTeams(sql, adminEvents, user)), Effect.andThen(joinInvitedWorkspaces(sql, adminEvents, user)))),
		hasProviderAccount: (userId, providerId) =>
			run(Effect.map(sql`select 1 from accounts where "userId" = ${userId} and "providerId" = ${providerId} limit 1`, (rows) => rows.length > 0)),
		revokeUserSessionsAtomic: (userId) => run(revokeUserSessionsInDb(sql, userId).pipe(Effect.map((found) => Option.getOrElse(found, (): readonly string[] => [])))),
		getAppName: () => run(branding.appName),
		isSavedMicrosoft: (revision) => run(signInProviders.isSaved(revision)),
		signedInWithMicrosoft: (userId, revision) => run(signInProviders.signedIn(userId, revision)),
		lookupSessionByToken: (token) =>
			run(Effect.map(sql<{ id: string; userId: string }>`select id, "userId" from sessions where token = ${token} limit 1`, (rows) => rows[0] ?? null)),
		beforeCall: (ctx) => run(adminAuthEvents.before(ctx)),
		afterCall: (ctx) => run(adminAuthEvents.after(ctx)),
		forgetCookie: (key, notify = false) => {
			const identity = notify ? sessions.identityOf(key) : undefined;
			sessions.evictKey(key);
			if (identity?.sessionId) emitInvalidation({ kind: "session", sessionId: identity.sessionId, userId: identity.userId });
		},
		forgetSession: (sessionId, userId) => {
			sessions.evictSession(sessionId);
			emitInvalidation({ kind: "session", sessionId, ...(userId !== undefined && { userId }) });
		},
		forgetUser: (userId) => {
			sessions.evictUser(userId);
			emitInvalidation({ kind: "user", userId });
		},
		forgetAllSessions,
		send: (email) => run(mailer.send(email)),
		log: (line) => run(Effect.log(line)),
	};

	const open = Effect.acquireRelease(
		Effect.sync(() => new Pool({ connectionString: Option.getOrUndefined(Option.map(config.databaseUrl, Redacted.value)), max: 5 })),
		// The process is stopping (startup.ts): a query still running does not hold it up.
		(pool) => Effect.promise(() => pool.end()).pipe(Effect.timeout(Duration.seconds(3)), Effect.ignore),
	).pipe(Scope.provide(scope));
	const pool = yield* Effect.cached(open);
	const secret = Option.getOrUndefined(Option.map(config.betterAuthSecret, Redacted.value));
	const authority = Option.getOrUndefined(config.microsoftAuthority);

	// Better Auth, made for the sign-in providers of one version (SignInProviders.ts), and made again when an
	// admin changes them. The one before answers the requests it has; both use the same pool and the same secret.
	const made = yield* Ref.make(Option.none<{ version: number; auth: BetterAuth }>());
	const instance = Effect.gen(function* () {
		// Without the database, Better Auth answers nothing either: a defect, as its own failed query is.
		const active = yield* Effect.orDie(signInProviders.active);
		const connections = yield* pool;
		const appName = yield* Effect.orDie(branding.appName);
		const { auth, reloaded } = yield* Ref.modify(made, (now) => {
			if (Option.isSome(now) && now.value.version === active.version) return [{ auth: now.value.auth, reloaded: false }, now];
			const next = build(connections, config.hosts, secret, appName, { microsoft: active.microsoft, authority, email: active.email }, callbacks);
			return [{ auth: next, reloaded: Option.isSome(now) }, Option.some({ version: active.version, auth: next })];
		});
		if (reloaded) forgetAllSessions();
		return auth;
	});

	const migrate = Effect.gen(function* () {
		const auth = yield* instance;
		const { runMigrations } = yield* Effect.promise(() => getMigrations(auth.options));
		yield* Effect.promise(() => runMigrations());
		// Better Auth adds "role" with no default, so people who signed up before the admin plugin would have none.
		yield* sql`alter table users alter column role set default 'user'`;
		yield* sql`update users set role = 'user' where role is null`;
		// Ponder matches emails without case (invites, /admin, scripts/admin.ts); the unique index on email can't serve lower(email).
		yield* sql`create index if not exists users_email_lower on users (lower(email))`;
		// One Ponder account for a provider's account, and one account of a provider for a Ponder account
		// (the hook in `build` says why). The hook checks first and gives the error its words; two
		// sign-ins at the same moment both pass that check, and these stop the second.
		yield* sql`create unique index if not exists accounts_provider_account on accounts ("providerId", "accountId")`;
		yield* sql`create unique index if not exists accounts_user_provider on accounts ("userId", "providerId")`;
		yield* installAdminModerationTriggers(sql);
	});

	const handler = (request: Request) => Effect.flatMap(instance, (auth) => Effect.promise(() => auth.handler(request)));

	const getSession = (headers: Headers) =>
		Effect.flatMap(instance, (auth) => Effect.promise(() => auth.api.getSession({ headers, query: { disableCookieCache: true } }))).pipe(Effect.map(Option.fromNullishOr));

	// No span: every /api request and the chat page ask, nearly always from memory.
	const session = Effect.fnUntraced(function* (headers: Headers) {
		// The signed value as it came: only a value that Better Auth checked before is ever found.
		const key = sessionKey(headers);
		const now = yield* Clock.currentTimeMillis;
		const kept = key ? sessions.get(key, now) : undefined;
		if (kept && new Date(kept.session.expiresAt).getTime() > now) return Option.some(kept);
		const found = yield* getSession(headers);
		if (key) sessions.remember(key, Option.getOrUndefined(found), now);
		return found;
	});

	const call = <A>(endpoint: (api: AuthApi) => Promise<A>) =>
		Effect.flatMap(instance, (auth) =>
			Effect.tryPromise({ try: () => endpoint(auth.api), catch: (error) => error }).pipe(
				Effect.catch((error) => {
					if (isAPIError(error)) return Effect.fail(new AuthRefused({ status: error.statusCode, reason: error.message }));
					if (isLastAdminTriggerError(error)) {
						return Effect.flatMap(Effect.orDie(branding.appName), (name) => Effect.fail(new AuthRefused({ status: 400, reason: `${name} needs at least one admin.` })));
					}
					return Effect.die(error);
				}),
			),
		);

	const oauthMetadata = (request: Request) =>
		Effect.flatMap(instance, (auth) => {
			const origin = strictOriginFor(config.hosts, request.headers, request.url);
			if (origin === null) {
				return Effect.succeed(
					new Response(JSON.stringify({ error: "invalid_request", error_description: "Untrusted host." }), { status: 400, headers: { "Content-Type": "application/json" } }),
				);
			}
			const pathname = new URL(request.url).pathname;
			if (pathname === "/.well-known/oauth-protected-resource" || pathname === "/.well-known/oauth-protected-resource/mcp") {
				return Effect.succeed(protectedResourceMetadataResponse(origin, request.method));
			}
			if (pathname === "/.well-known/oauth-authorization-server") {
				return Effect.promise(() => auth.handler(rewriteWellKnownRequest(request, "/api/auth/.well-known/oauth-authorization-server")));
			}
			if (pathname === "/.well-known/openid-configuration") {
				return Effect.promise(() => auth.handler(rewriteWellKnownRequest(request, "/api/auth/.well-known/openid-configuration")));
			}
			return Effect.promise(() => auth.handler(request));
		});

	const verifyMcp = (request: Request, requiredScopes?: readonly string[]) => {
		const origin = strictOriginFor(config.hosts, request.headers, request.url);
		if (origin === null) {
			return Effect.succeed({
				ok: false as const,
				response: new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Untrusted host." }, id: null }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				}),
			});
		}
		return Effect.flatMap(instance, (auth) => Effect.promise(() => verifyMcpRequest(auth, origin, request, requiredScopes)));
	};

	const inspectQuery = (oauthQuery: string) =>
		Effect.flatMap(instance, (auth) => Effect.promise(() => inspectOAuthQuery(auth, secret ?? "", oauthQuery))).pipe(Effect.map(Option.fromNullishOr));

	const listConsents = (userId: string) => Effect.flatMap(instance, (auth) => Effect.promise(() => listUserConsents(auth, userId)));
	const revokeConsent = (userId: string, consentId: string) => Effect.flatMap(instance, (auth) => Effect.promise(() => revokeUserConsent(auth, userId, consentId)));
	const revokeUserTokens = (userId: string) => Effect.flatMap(instance, (auth) => Effect.promise(() => revokeAllUserOAuthTokens(auth, userId)));
	const forgetSessionEffect = (sessionId: string, userId?: string) => Effect.sync(() => callbacks.forgetSession(sessionId, userId));
	const forgetUserEffect = (userId: string) => Effect.sync(() => callbacks.forgetUser(userId));

	const onInvalidate = (listener: (event: AuthInvalidation) => void) => {
		invalidationListeners.add(listener);
		return () => {
			invalidationListeners.delete(listener);
		};
	};

	return Auth.of({
		migrate,
		handler,
		session,
		getSession,
		call,
		oauthMetadata,
		verifyMcpRequest: verifyMcp,
		inspectOAuthQuery: inspectQuery,
		listOAuthConsents: listConsents,
		revokeOAuthConsent: revokeConsent,
		revokeUserOAuthTokens: revokeUserTokens,
		forgetSession: forgetSessionEffect,
		forgetUser: forgetUserEffect,
		onInvalidate,
	});
});

export const layer = Layer.effect(Auth, make);

function protoFor(host: string, headers: Headers): "http" | "https" {
	const forwarded = headers.get("x-forwarded-proto")?.split(",")[0].trim();
	if (forwarded === "http" || forwarded === "https") return forwarded;
	return isLocalHost(host) ? "http" : "https";
}

/**
 * Resolves the external origin ONLY when the request's Host / X-Forwarded-Host is listed
 * in PONDER_HOSTS; returns null for unknown hosts (no silent fallback to hosts[0]).
 */
export function strictOriginFor(hosts: ReadonlyArray<string>, headers: Headers, requestUrl?: string): string | null {
	const headerHost = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim();
	let asked = headerHost;
	if (asked.length === 0 && requestUrl !== undefined) {
		try {
			asked = new URL(requestUrl).host;
		} catch {
			asked = "";
		}
	}
	if (!hosts.includes(asked)) return null;
	return `${protoFor(asked, headers)}://${asked}`;
}

/**
 * The address people open Ponder at, for links in emails and alerts: the host of this
 * request if it is one of PONDER_HOSTS, else the first of them.
 */
export function originFor(hosts: ReadonlyArray<string>, headers: Headers) {
	const asked = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim();
	const host = hosts.includes(asked) ? asked : hosts[0];
	return `${protoFor(host, headers)}://${host}`;
}

/** The origins a request to Ponder may come from: its pages on PONDER_HOSTS. */
export const trustedOrigins = (hosts: ReadonlyArray<string>) => hosts.flatMap((host) => [`https://${host}`, `http://${host}`]);

/** originFor with the hosts of PonderConfig. */
export const appOrigin = (headers: Headers) => PonderConfig.PonderConfig.useSync((config) => originFor(config.hosts, headers));

/** strictOriginFor with the hosts of PonderConfig. */
export const strictOrigin = (headers: Headers, requestUrl?: string) =>
	PonderConfig.PonderConfig.useSync((config) => Option.fromNullishOr(strictOriginFor(config.hosts, headers, requestUrl)));

/** The type of code a request to send one asks for. Better Auth types a hook's body as `any`. */
function codeType(body: unknown) {
	return Predicate.hasProperty(body, "type") ? body.type : undefined;
}

/** The provider whose sign-in this request ends (GET /callback/<provider>), for a database hook. None for any other request. */
function callbackProvider(ctx: unknown) {
	if (!Predicate.hasProperty(ctx, "path") || ctx.path !== "/callback/:id") return undefined;
	return Predicate.hasProperty(ctx, "params") && Predicate.hasProperty(ctx.params, "id") ? ctx.params.id : undefined;
}

function bodyString(body: unknown, field: string): string | undefined {
	if (!Predicate.hasProperty(body, field)) return undefined;
	const value = body[field];
	return value === undefined || value === null ? undefined : String(value);
}

const ALLOWED_ADMIN_USER_UPDATE_FIELDS = new Set(["email", "name", "image", "emailVerified"]);

function hasDisallowedUserUpdateField(body: unknown): boolean {
	if (!Predicate.hasProperty(body, "data") || typeof body.data !== "object" || body.data === null) return false;
	return Object.keys(body.data).some((field) => !ALLOWED_ADMIN_USER_UPDATE_FIELDS.has(field));
}

function isLastAdminTriggerError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	const code = "code" in error ? error.code : undefined;
	const message = "message" in error ? String(error.message) : "";
	if (code === "P0001" && message.includes("LAST_ADMIN")) return true;
	if ("cause" in error) return isLastAdminTriggerError(error.cause);
	return false;
}

function isUserActivelyBanned(user: { banned?: boolean | null; banExpires?: Date | string | null }): boolean {
	if (user.banned !== true) return false;
	if (user.banExpires === null || user.banExpires === undefined) return true;
	const ms = user.banExpires instanceof Date ? user.banExpires.getTime() : Date.parse(user.banExpires);
	return Number.isNaN(ms) || ms > Date.now();
}

/**
 * Overrides Better Auth's `/admin/revoke-user-sessions` and `/revoke-sessions` so forced sign-out
 * commits session deletion and OAuth grant invalidation atomically in one Postgres transaction.
 */
function atomicRevokeSessionsPlugin(run: Pick<Callbacks, "revokeUserSessionsAtomic" | "forgetSession" | "forgetUser">) {
	return {
		id: "ponder-atomic-revoke-sessions",
		endpoints: {
			revokeUserSessions: createAuthEndpoint(
				"/admin/revoke-user-sessions",
				{
					method: "POST",
					body: z.object({ userId: z.string().min(1) }),
					use: [sensitiveSessionMiddleware],
				},
				async (ctx) => {
					const user = ctx.context.session.user as { role?: string | null; banned?: boolean | null; banExpires?: Date | string | null };
					if (roleFrom(user.role ?? null) !== "admin" || isUserActivelyBanned(user)) {
						throw new APIError("FORBIDDEN", { message: "You are not allowed to revoke user sessions." });
					}
					const revokedSessions = await run.revokeUserSessionsAtomic(ctx.body.userId);
					for (const sid of revokedSessions) run.forgetSession(sid, ctx.body.userId);
					run.forgetUser(ctx.body.userId);
					return ctx.json({ success: true });
				},
			),
			revokeSessions: createAuthEndpoint(
				"/revoke-sessions",
				{
					method: "POST",
					use: [sensitiveSessionMiddleware],
					requireHeaders: true,
				},
				async (ctx) => {
					const userId = ctx.context.session.user.id;
					const revokedSessions = await run.revokeUserSessionsAtomic(userId);
					for (const sid of revokedSessions) run.forgetSession(sid, userId);
					run.forgetUser(userId);
					deleteSessionCookie(ctx);
					return ctx.json({ status: true });
				},
			),
		},
	} satisfies BetterAuthPlugin;
}

/** Evicts only the sessions affected by a Better Auth call; sign-in never wipes other users' caches. */
function evictAfterAuth(
	ctx: { path?: string; headers?: Headers; body?: unknown; context: { session?: { user?: { id?: string } } | null } },
	revokedTarget: { id: string; userId: string } | null,
	run: Pick<Callbacks, "forgetCookie" | "forgetSession" | "forgetUser" | "forgetAllSessions">,
) {
	const path = ctx.path ?? "";
	if (READ_ONLY_PATHS.has(path) || isOAuthPath(path)) return;
	const cookieKey = ctx.headers ? sessionKey(ctx.headers) : undefined;
	if (SIGN_IN_PATHS.has(path)) {
		if (cookieKey) run.forgetCookie(cookieKey, false);
		return;
	}
	if (path === "/sign-out") {
		if (cookieKey) run.forgetCookie(cookieKey, true);
		return;
	}
	if (path === "/admin/revoke-user-session") {
		if (revokedTarget) run.forgetSession(revokedTarget.id, revokedTarget.userId);
		return;
	}
	if (ADMIN_USER_PATHS.has(path)) {
		const userId = bodyString(ctx.body, "userId");
		if (userId) run.forgetUser(userId);
		else run.forgetAllSessions();
		return;
	}
	if (SELF_USER_PATHS.has(path)) {
		const userId = ctx.context.session?.user?.id;
		if (userId) run.forgetUser(userId);
		else run.forgetAllSessions();
		return;
	}
	run.forgetAllSessions();
}
