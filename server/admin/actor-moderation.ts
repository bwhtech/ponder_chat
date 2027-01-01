import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import * as Auth from "../auth/Auth.ts";
import { banUserInDb, revokeUserSessionsInDb, setUserRoleInDb, unbanUserInDb, type ModeratedUser } from "../auth/admin-users.ts";
import * as Branding from "../branding/Branding.ts";
import type * as Accounts from "../people/Accounts.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";

/**
 * Actor-based user moderation actions (role, ban, unban, sign-out) for callers without a
 * browser session cookie (e.g. OAuth 2.1 MCP clients). Durable OAuth invalidation commits
 * inside the SAME Postgres transaction as ban and forced sign-out; cache eviction and
 * audit recording then run unconditionally after commit.
 */
type ModerationDeps = PgClient.PgClient | Auth.Auth | AdminEvents.AdminEvents | Branding.Branding;

function banSnapshot(user: ModeratedUser) {
	return {
		banned: user.banned ?? false,
		banReason: user.banReason,
		banExpires: user.banExpires ? user.banExpires.toISOString() : null,
	};
}

const evictUserCaches = Effect.fnUntraced(function* (userId: string, revokedSessions: readonly string[]) {
	const auth = yield* Auth.Auth;
	for (const sessionId of revokedSessions) {
		yield* auth.forgetSession(sessionId, userId);
	}
	yield* auth.forgetUser(userId);
});

export const setRoleByActor = Effect.fn("ActorModeration.setRole")(function* (
	actor: AdminActions.Actor,
	userId: string,
	role: Accounts.Role,
): Effect.fn.Return<void, AdminActions.LastAdmin | AdminActions.NoOne | SqlError, ModerationDeps> {
	const sql = yield* PgClient.PgClient;
	const outcome = yield* setUserRoleInDb(sql, userId, role);
	if (outcome.status === "not_found") return yield* new AdminActions.NoOne();
	if (outcome.status === "last_admin") return yield* new AdminActions.LastAdmin({ appName: yield* Branding.Branding.use((b) => b.appName) });
	yield* Auth.Auth.use((auth) => auth.forgetUser(userId));
	yield* AdminEvents.AdminEvents.use((events) =>
		events.record({
			actor,
			action: "set-role",
			target: userId,
			before: { role: outcome.diff.before.role },
			after: { role: outcome.diff.after.role },
		}),
	);
});

export const banByActor = Effect.fn("ActorModeration.ban")(function* (
	actor: AdminActions.Actor,
	input: AdminActions.Ban,
): Effect.fn.Return<void, AdminActions.LastAdmin | AdminActions.NoOne | Auth.AuthRefused | SqlError, ModerationDeps> {
	if (input.userId === actor.id) {
		return yield* new Auth.AuthRefused({ status: 400, reason: "You cannot ban yourself." });
	}
	const sql = yield* PgClient.PgClient;
	const outcome = yield* banUserInDb(sql, input);
	if (outcome.status === "not_found") return yield* new AdminActions.NoOne();
	if (outcome.status === "last_admin") return yield* new AdminActions.LastAdmin({ appName: yield* Branding.Branding.use((b) => b.appName) });
	yield* evictUserCaches(input.userId, outcome.revokedSessions);
	yield* AdminEvents.AdminEvents.use((events) =>
		events.record({
			actor,
			action: "ban-user",
			target: input.userId,
			before: banSnapshot(outcome.diff.before),
			after: banSnapshot(outcome.diff.after),
		}),
	);
});

export const unbanByActor = Effect.fn("ActorModeration.unban")(function* (
	actor: AdminActions.Actor,
	userId: string,
): Effect.fn.Return<void, AdminActions.NoOne | SqlError, ModerationDeps> {
	const sql = yield* PgClient.PgClient;
	const updated = yield* unbanUserInDb(sql, userId);
	if (Option.isNone(updated)) return yield* new AdminActions.NoOne();
	yield* Auth.Auth.use((auth) => auth.forgetUser(userId));
	yield* AdminEvents.AdminEvents.use((events) =>
		events.record({
			actor,
			action: "unban-user",
			target: userId,
			before: banSnapshot(updated.value.before),
			after: banSnapshot(updated.value.after),
		}),
	);
});

export const signOutByActor = Effect.fn("ActorModeration.signOut")(function* (
	actor: AdminActions.Actor,
	userId: string,
): Effect.fn.Return<void, AdminActions.NoOne | SqlError, ModerationDeps> {
	const sql = yield* PgClient.PgClient;
	const revokedSessions = yield* revokeUserSessionsInDb(sql, userId);
	if (Option.isNone(revokedSessions)) return yield* new AdminActions.NoOne();
	yield* evictUserCaches(userId, revokedSessions.value);
	yield* AdminEvents.AdminEvents.use((events) =>
		events.record({
			actor,
			action: "revoke-user-sessions",
			target: userId,
		}),
	);
});
