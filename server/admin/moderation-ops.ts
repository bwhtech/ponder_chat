import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Auth from "../auth/Auth.ts";
import { AuthRefused } from "../auth/Auth.ts";
import { banUserInDb, revokeUserSessionsInDb, setUserRoleInDb, unbanUserInDb, type ModeratedUser } from "../auth/admin-users.ts";
import type * as Branding from "../branding/Branding.ts";
import type * as Accounts from "../people/Accounts.ts";
import type { Actor, Ban, LastAdmin, NoOne } from "./AdminActions.ts";
import type * as AdminEvents from "./AdminEvents.ts";

/**
 * Internal implementation of actor-based user moderation (role, ban, unban, sign-out)
 * behind the `AdminActions` seam. Used by non-cookie callers such as `/mcp`.
 */

type ModerationDeps = {
	readonly sql: PgClient.PgClient;
	readonly auth: Auth.Auth["Service"];
	readonly events: AdminEvents.AdminEvents["Service"];
	readonly branding: Branding.Branding["Service"];
	readonly noOne: () => NoOne;
	readonly lastAdmin: (appName: string) => LastAdmin;
};

function banSnapshot(user: ModeratedUser) {
	return {
		banned: user.banned ?? false,
		banReason: user.banReason,
		banExpires: user.banExpires ? user.banExpires.toISOString() : null,
	};
}

export function makeActorModeration({ sql, auth, events, branding, noOne, lastAdmin }: ModerationDeps) {
	const evictUserCaches = Effect.fnUntraced(function* (userId: string, revokedSessions: readonly string[]) {
		for (const sessionId of revokedSessions) {
			yield* auth.forgetSession(sessionId, userId);
		}
		yield* auth.forgetUser(userId);
	});

	const setRoleByActor = Effect.fn("AdminActions.setRoleByActor")(function* (actor: Actor, userId: string, role: Accounts.Role) {
		const outcome = yield* setUserRoleInDb(sql, userId, role);
		if (outcome.status === "not_found") return yield* noOne();
		if (outcome.status === "last_admin") return yield* lastAdmin(yield* branding.appName);
		yield* auth.forgetUser(userId);
		yield* events.record({
			actor,
			action: "set-role",
			target: userId,
			before: { role: outcome.diff.before.role },
			after: { role: outcome.diff.after.role },
		});
	});

	const banByActor = Effect.fn("AdminActions.banByActor")(function* (actor: Actor, input: Ban) {
		if (input.userId === actor.id) {
			return yield* new AuthRefused({ status: 400, reason: "You cannot ban yourself." });
		}
		const outcome = yield* banUserInDb(sql, input);
		if (outcome.status === "not_found") return yield* noOne();
		if (outcome.status === "last_admin") return yield* lastAdmin(yield* branding.appName);
		yield* evictUserCaches(input.userId, outcome.revokedSessions);
		yield* events.record({
			actor,
			action: "ban-user",
			target: input.userId,
			before: banSnapshot(outcome.diff.before),
			after: banSnapshot(outcome.diff.after),
		});
	});

	const unbanByActor = Effect.fn("AdminActions.unbanByActor")(function* (actor: Actor, userId: string) {
		const updated = yield* unbanUserInDb(sql, userId);
		if (Option.isNone(updated)) return yield* noOne();
		yield* auth.forgetUser(userId);
		yield* events.record({
			actor,
			action: "unban-user",
			target: userId,
			before: banSnapshot(updated.value.before),
			after: banSnapshot(updated.value.after),
		});
	});

	const signOutByActor = Effect.fn("AdminActions.signOutByActor")(function* (actor: Actor, userId: string) {
		const revokedSessions = yield* revokeUserSessionsInDb(sql, userId);
		if (Option.isNone(revokedSessions)) return yield* noOne();
		yield* evictUserCaches(userId, revokedSessions.value);
		yield* events.record({
			actor,
			action: "revoke-user-sessions",
			target: userId,
		});
	});

	return { setRoleByActor, banByActor, unbanByActor, signOutByActor };
}
