/** Targeted eviction behavior of SessionCache (session-cache.ts). */
import { assert, describe, it } from "@effect/vitest";
import { SessionCache, sessionKey } from "./session-cache.ts";

type FakeSession = { user: { id: string }; session: { id: string } };

const makeCache = () => new SessionCache<FakeSession>((entry) => ({ userId: entry.user.id, sessionId: entry.session.id }));

describe("SessionCache", () => {
	it("evicts by session id or user id without wiping other users' sessions", () => {
		const cache = makeCache();
		const now = 1_000;
		const ana1: FakeSession = { user: { id: "ana" }, session: { id: "s-ana-1" } };
		const ana2: FakeSession = { user: { id: "ana" }, session: { id: "s-ana-2" } };
		const bob1: FakeSession = { user: { id: "bob" }, session: { id: "s-bob-1" } };

		cache.remember("cookie-ana-1", ana1, now);
		cache.remember("cookie-ana-2", ana2, now);
		cache.remember("cookie-bob-1", bob1, now);

		// Evicting one session leaves Ana's other device and Bob untouched.
		cache.evictSession("s-ana-1");
		assert.isUndefined(cache.get("cookie-ana-1", now));
		assert.strictEqual(cache.get("cookie-ana-2", now), ana2);
		assert.strictEqual(cache.get("cookie-bob-1", now), bob1);

		// Evicting a user removes all remaining sessions of Ana, leaving Bob intact.
		cache.evictUser("ana");
		assert.isUndefined(cache.get("cookie-ana-2", now));
		assert.strictEqual(cache.get("cookie-bob-1", now), bob1);

		// Evicting by cookie key removes Bob cleanly.
		assert.deepStrictEqual(cache.identityOf("cookie-bob-1"), { userId: "bob", sessionId: "s-bob-1" });
		cache.evictKey("cookie-bob-1");
		assert.isUndefined(cache.get("cookie-bob-1", now));
		assert.isUndefined(cache.identityOf("cookie-bob-1"));
	});

	it("extracts plain and __Secure- Better Auth session cookies", () => {
		assert.strictEqual(sessionKey(new Headers({ cookie: "a=1; better-auth.session_token=tok.sig; b=2" })), "tok.sig");
		assert.strictEqual(sessionKey(new Headers({ cookie: "__Secure-better-auth.session_token=sec.sig" })), "sec.sig");
		assert.isUndefined(sessionKey(new Headers()));
	});
});
