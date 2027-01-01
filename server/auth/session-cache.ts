/**
 * Who a session cookie belongs to, kept in memory for a minute: every /api request and the
 * chat page ask (app.ts, boot-page.ts), and Better Auth reads the session and its person
 * from Postgres each time. Its own cache (session.cookieCache in Auth.ts) never reaches the
 * browser here, since the check runs through auth.api and its Set-Cookie goes nowhere.
 *
 * This cache cannot make a revoked session live on, as a cookie would for five minutes:
 * every change goes through Better Auth in this process (sign-out, revoked sessions, bans,
 * an admin's edit of a person), and its hooks evict the affected user or session (Auth.ts).
 * Ponder runs one server process (startup.ts). A session that ends by its date is checked
 * too (Auth.ts). The role is not taken from here: it is read from the database
 * (people/Accounts.ts).
 *
 * Plain code: Auth.ts gives it the time.
 */
const KEEP_MS = 60_000;
/** Enough for every device of a small group; past it the oldest go first. */
const MAX_SESSIONS = 1000;

/** The signed session cookie, under its plain or its __Secure- name. */
const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;]+)/;

/** The key a request's session is kept under: its signed cookie, as it came. */
export function sessionKey(headers: Headers): string | undefined {
	return SESSION_COOKIE.exec(headers.get("cookie") ?? "")?.[1];
}

export type SessionIdentity = { readonly userId: string; readonly sessionId?: string };

type Entry<Session> = { readonly session: Session; readonly userId?: string; readonly sessionId?: string; readonly until: number };

export class SessionCache<Session> {
	private sessions = new Map<string, Entry<Session>>();
	private byUser = new Map<string, Set<string>>();
	private bySessionId = new Map<string, Set<string>>();

	constructor(private readonly identify?: (session: Session) => SessionIdentity) {}

	/** The session kept for this key, if it was kept less than a minute before `now`. */
	get(key: string, now: number): Session | undefined {
		const kept = this.sessions.get(key);
		if (!kept) return undefined;
		if (kept.until > now) return kept.session;
		this.removeKey(key, kept);
		return undefined;
	}

	/** Identity previously cached for this cookie key, if any (used during sign-out eviction). */
	identityOf(key: string): SessionIdentity | undefined {
		const kept = this.sessions.get(key);
		if (!kept?.userId) return undefined;
		return { userId: kept.userId, ...(kept.sessionId !== undefined && { sessionId: kept.sessionId }) };
	}

	/** Keeps the session that Better Auth found for the key; none forgets it. */
	remember(key: string, session: Session | undefined, now: number) {
		this.evictKey(key);
		if (!session) return;
		if (this.sessions.size >= MAX_SESSIONS) {
			const oldestKey = this.sessions.keys().next().value;
			if (oldestKey !== undefined) this.evictKey(oldestKey);
		}
		const identity = this.identify?.(session);
		const entry: Entry<Session> = {
			session,
			userId: identity?.userId,
			sessionId: identity?.sessionId,
			until: now + KEEP_MS,
		};
		this.sessions.set(key, entry);
		if (entry.userId) addToIndex(this.byUser, entry.userId, key);
		if (entry.sessionId) addToIndex(this.bySessionId, entry.sessionId, key);
	}

	/** Evicts one cached session by its signed cookie value. */
	evictKey(key: string) {
		const existing = this.sessions.get(key);
		if (existing) this.removeKey(key, existing);
	}

	/** Evicts cached entries for a specific Better Auth session id. */
	evictSession(sessionId: string) {
		const keys = this.bySessionId.get(sessionId);
		if (!keys) return;
		for (const key of Array.from(keys)) this.evictKey(key);
	}

	/** Evicts every cached session belonging to `userId`. */
	evictUser(userId: string) {
		const keys = this.byUser.get(userId);
		if (!keys) return;
		for (const key of Array.from(keys)) this.evictKey(key);
	}

	/** Clears every cached session (fallback for global provider changes or unknown mutations). */
	clear() {
		this.sessions.clear();
		this.byUser.clear();
		this.bySessionId.clear();
	}

	private removeKey(key: string, entry: Entry<Session>) {
		this.sessions.delete(key);
		if (entry.userId) removeFromIndex(this.byUser, entry.userId, key);
		if (entry.sessionId) removeFromIndex(this.bySessionId, entry.sessionId, key);
	}
}

function addToIndex(index: Map<string, Set<string>>, group: string, key: string) {
	let keys = index.get(group);
	if (!keys) {
		keys = new Set();
		index.set(group, keys);
	}
	keys.add(key);
}

function removeFromIndex(index: Map<string, Set<string>>, group: string, key: string) {
	const keys = index.get(group);
	if (!keys) return;
	keys.delete(key);
	if (keys.size === 0) index.delete(group);
}
