import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Secrets from "../secrets/Secrets.ts";
import type { EmbedSession } from "../workspaces/dashboards/Dashboards.ts";

/**
 * The embed host's own cookies (docs/adr/0002). `ponder_embed` holds the session, sealed
 * (secrets/Secrets.ts) with a context of its own, so no other sealed value opens as one. It
 * is HttpOnly, and the only cookie the proxy reads.
 *
 * Frappe's own pages read two cookies in script: Desk shows "Session Expired" without
 * `user_id`, and Frappe Builder loops back to its login. So the launch sets `user_id` and
 * `system_user`, which say who the person is and nothing secret. Never `sid`: the proxy
 * signs every request with the person's token instead.
 */
export const SESSION_COOKIE = "ponder_embed";
const CONTEXT = "embed:session:cookie";
/**
 * How long a session lasts. Each request is checked again anyway (Dashboards.authorizeSession),
 * with the Ponder session that launched it: signing out of Ponder ends it at once.
 */
export const SESSION_SECONDS = 8 * 60 * 60;

const SealedSession = Schema.fromJsonString(
	Schema.Struct({
		userId: Schema.String,
		workspaceId: Schema.String,
		dashboardId: Schema.String,
		sharedConnectorId: Schema.String,
		frappeOrigin: Schema.String,
		parentOrigin: Schema.String,
		/** The launching Ponder session's id (Dashboards.authorizeSession checks it is still live). */
		sessionId: Schema.String,
		/** When it ends, in milliseconds since the epoch. */
		exp: Schema.Number,
	}),
);

export const sealSession = Effect.fnUntraced(function* (session: EmbedSession) {
	const exp = (yield* Clock.currentTimeMillis) + SESSION_SECONDS * 1000;
	return yield* Secrets.Secrets.use((secrets) => secrets.seal(CONTEXT, JSON.stringify({ ...session, exp })));
});

/** The session in the cookie, when it opens, decodes and has not ended. */
export const openSession = Effect.fnUntraced(function* (sealed: string | undefined) {
	if (!sealed) return Option.none<EmbedSession>();
	const json = yield* Secrets.Secrets.use((secrets) => secrets.unseal(CONTEXT, sealed)).pipe(Effect.option);
	if (Option.isNone(json)) return Option.none<EmbedSession>();
	const decoded = yield* Schema.decodeUnknownEffect(SealedSession)(json.value).pipe(Effect.option);
	if (Option.isNone(decoded) || decoded.value.exp <= (yield* Clock.currentTimeMillis)) return Option.none<EmbedSession>();
	const { exp: _exp, ...session } = decoded.value;
	return Option.some<EmbedSession>(session);
});

type CookieOptions = { httpOnly: boolean; sameSite: "Lax" | "None"; maxAge: number };

/** One Set-Cookie value. Always Secure: browsers keep it on https, and on http://*.localhost, which they count as secure. */
export function setCookie(name: string, value: string, { httpOnly, sameSite, maxAge }: CookieOptions) {
	return [`${name}=${value}`, "Path=/", `Max-Age=${maxAge}`, `SameSite=${sameSite}`, "Secure", ...(httpOnly ? ["HttpOnly"] : [])].join("; ");
}

/** The three cookies of a launch: the session, and the two that Frappe's pages read. */
export function launchCookies(sealed: string, user: string, systemUser: boolean, sameSite: "Lax" | "None") {
	return [
		setCookie(SESSION_COOKIE, sealed, { httpOnly: true, sameSite, maxAge: SESSION_SECONDS }),
		setCookie("user_id", encodeURIComponent(user), { httpOnly: false, sameSite, maxAge: SESSION_SECONDS }),
		setCookie("system_user", systemUser ? "yes" : "no", { httpOnly: false, sameSite, maxAge: SESSION_SECONDS }),
	];
}

/** A cookie's value from a Cookie header, as the browser sent it. */
export function cookieValue(header: string | undefined, name: string) {
	for (const part of (header ?? "").split(";")) {
		const index = part.indexOf("=");
		if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
	}
	return undefined;
}

export type EmbedAuthzInvalidation =
	| { readonly kind: "all" }
	| { readonly kind: "session"; readonly sessionId: string; readonly userId?: string }
	| { readonly kind: "user"; readonly userId: string }
	| { readonly kind: "workspace"; readonly workspaceId: string; readonly userId?: string }
	| { readonly kind: "dashboard"; readonly dashboardId: string }
	| { readonly kind: "connector"; readonly sharedConnectorId: string; readonly workspaceId?: string; readonly userId?: string }
	| { readonly kind: "connection"; readonly connectionId: string };

export type CachedEmbedAuthz = {
	readonly sessionId: string;
	readonly dashboardId: string;
	readonly userId: string;
	readonly workspaceId: string;
	readonly sharedConnectorId: string;
	readonly connectionId: string;
	readonly frappeOrigin: string;
	readonly accessToken: string;
	readonly until: number;
};

const MAX_AUTHZ_ENTRIES = 2_000;

/** Key for a verified embed session + dashboard + connector + origin tuple. */
export function embedAuthzKey(session: Omit<EmbedSession, "parentOrigin">): string {
	return `${session.sessionId}\0${session.dashboardId}\0${session.userId}\0${session.workspaceId}\0${session.sharedConnectorId}\0${session.frappeOrigin}`;
}

/** Whether a cached or in-flight embed session matches an invalidation filter. */
export function matchesAuthzInvalidation(
	target: Pick<EmbedSession, "sessionId" | "dashboardId" | "userId" | "workspaceId" | "sharedConnectorId"> & { readonly connectionId?: string },
	filter: EmbedAuthzInvalidation,
): boolean {
	switch (filter.kind) {
		case "all":
			return true;
		case "session":
			return target.sessionId === filter.sessionId && (filter.userId === undefined || target.userId === filter.userId);
		case "user":
			return target.userId === filter.userId;
		case "workspace":
			return target.workspaceId === filter.workspaceId && (filter.userId === undefined || target.userId === filter.userId);
		case "dashboard":
			return target.dashboardId === filter.dashboardId;
		case "connector":
			return (
				target.sharedConnectorId === filter.sharedConnectorId &&
				(filter.workspaceId === undefined || target.workspaceId === filter.workspaceId) &&
				(filter.userId === undefined || target.userId === filter.userId)
			);
		case "connection":
			// In-flight lookups do not know connectionId yet: evict conservatively when a connectionId is invalidated.
			return target.connectionId === undefined || target.connectionId === filter.connectionId;
	}
}

/** Short-lived, invalidating in-process cache of verified Dashboard embed authorizations. */
export class EmbedAuthzCache {
	private entries = new Map<string, CachedEmbedAuthz>();
	private epoch = 0;

	get currentEpoch() {
		return this.epoch;
	}

	get(key: string, now: number): string | undefined {
		const found = this.entries.get(key);
		if (!found) return undefined;
		if (found.until > now) return found.accessToken;
		this.entries.delete(key);
		return undefined;
	}

	set(key: string, entry: CachedEmbedAuthz, startEpoch: number, now: number) {
		if (startEpoch !== this.epoch || entry.until <= now) return;
		this.entries.delete(key);
		if (this.entries.size >= MAX_AUTHZ_ENTRIES) {
			const oldest = this.entries.keys().next().value;
			if (oldest !== undefined) this.entries.delete(oldest);
		}
		this.entries.set(key, entry);
	}

	invalidate(filter: EmbedAuthzInvalidation) {
		this.epoch++;
		if (filter.kind === "all") {
			this.entries.clear();
			return;
		}
		for (const [key, entry] of this.entries) {
			if (matchesAuthzInvalidation(entry, filter)) this.entries.delete(key);
		}
	}
}
