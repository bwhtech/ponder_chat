import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Accounts from "../people/Accounts.ts";

/**
 * Transactional Postgres user-moderation helpers shared by MCP and auth hooks.
 * Serializes active-admin demotions and bans behind `pg_advisory_xact_lock`, commits
 * durable OAuth consent/token/code invalidation inside the SAME transaction as ban or
 * forced sign-out, and returns deleted session IDs so back-channel logout runs identically.
 */
const UserRow = Schema.Struct({
	id: Schema.String,
	email: Schema.String,
	role: Schema.NullOr(Schema.String),
	banned: Schema.NullOr(Schema.Boolean),
	banReason: Schema.NullOr(Schema.String),
	banExpires: Schema.NullOr(Schema.Date),
});

export type ModeratedUser = typeof UserRow.Type;
export type ModerationDiff = { readonly before: ModeratedUser; readonly after: ModeratedUser };
export type ModerationOutcome =
	{ readonly status: "ok"; readonly diff: ModerationDiff; readonly revokedSessions: readonly string[] } | { readonly status: "not_found" } | { readonly status: "last_admin" };

export const findModeratedUser = (sql: PgClient.PgClient, userId: string): Effect.Effect<Option.Option<ModeratedUser>, SqlError> => {
	const query = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: UserRow,
		execute: (id) => sql`select id, email, role, banned, "banReason", "banExpires" from users where id = ${id}`,
	});
	return query(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
};

/** Locks the target user row FOR UPDATE before acquiring the advisory lock, matching Postgres UPDATE trigger lock order. */
const findModeratedUserForUpdate = (sql: PgClient.PgClient, userId: string): Effect.Effect<Option.Option<ModeratedUser>, SqlError> => {
	const query = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: UserRow,
		execute: (id) => sql`select id, email, role, banned, "banReason", "banExpires" from users where id = ${id} for update`,
	});
	return query(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
};

function isRoleAdmin(role: string | null): boolean {
	return Accounts.roleFrom(role) === "admin";
}

function lockAdminModeration(sql: PgClient.PgClient) {
	return sql`select pg_advisory_xact_lock(hashtext('ponder:admin-moderation'))`;
}

function countOtherActiveAdmins(sql: PgClient.PgClient, excludeUserId: string): Effect.Effect<number, SqlError> {
	return Effect.map(
		sql<{ count: number }>`
			select count(*)::int as count from users
			where id <> ${excludeUserId}
				and exists (select 1 from unnest(string_to_array(coalesce(role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
				and (banned is not true or ("banExpires" is not null and "banExpires" <= now()))`,
		(rows) => rows[0]?.count ?? 0,
	);
}

function deleteUserSessions(sql: PgClient.PgClient, userId: string): Effect.Effect<string[], SqlError> {
	return Effect.map(sql<{ id: string }>`delete from sessions where "userId" = ${userId} returning id`, (rows) => rows.map((row) => row.id));
}

/**
 * Installs Postgres-level triggers shared by browser (Better Auth) and MCP moderation:
 * 1) `users_enforce_active_admin` serializes active-admin demotions and bans behind the
 *    `ponder:admin-moderation` advisory lock so zero active admins is impossible.
 * 2) `users_revoke_oauth_on_ban` commits durable OAuth consent/token/code invalidation
 *    inside the same transaction as any active ban.
 */
export const installAdminModerationTriggers = Effect.fn("AdminUsers.installTriggers")(function* (sql: PgClient.PgClient): Effect.fn.Return<void, SqlError> {
	yield* sql`
		create or replace function ponder_enforce_active_admin() returns trigger as $$
		declare
			was_active_admin boolean;
			now_active_admin boolean;
			other_admins int;
		begin
			was_active_admin := exists (select 1 from unnest(string_to_array(coalesce(old.role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
				and (old.banned is not true or (old."banExpires" is not null and old."banExpires" <= now()));
			now_active_admin := exists (select 1 from unnest(string_to_array(coalesce(new.role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
				and (new.banned is not true or (new."banExpires" is not null and new."banExpires" <= now()));
			if was_active_admin and not now_active_admin then
				perform pg_advisory_xact_lock(hashtext('ponder:admin-moderation'));
				select count(*)::int into other_admins from users
				where id <> old.id
					and exists (select 1 from unnest(string_to_array(coalesce(role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
					and (banned is not true or ("banExpires" is not null and "banExpires" <= now()));
				if other_admins = 0 then
					raise exception 'LAST_ADMIN' using errcode = 'P0001';
				end if;
			end if;
			return new;
		end;
		$$ language plpgsql`;
	yield* sql`drop trigger if exists users_enforce_active_admin on users`;
	yield* sql`create trigger users_enforce_active_admin before update on users for each row execute function ponder_enforce_active_admin()`;
	yield* sql`
		create or replace function ponder_revoke_oauth_on_ban() returns trigger as $$
		declare
			removed_consents text[];
		begin
			if new.banned is true
				and (new."banExpires" is null or new."banExpires" > now())
				and (old.banned is not true or old."banExpires" is distinct from new."banExpires")
			then
				if to_regclass('"oauthConsent"') is not null then
					with deleted as (delete from "oauthConsent" where "userId" = new.id returning id)
					select coalesce(array_agg(id), '{}'::text[]) into removed_consents from deleted;
				else
					removed_consents := '{}'::text[];
				end if;
				if to_regclass('"oauthRefreshToken"') is not null then
					update "oauthRefreshToken" set revoked = now() where "userId" = new.id and revoked is null;
				end if;
				if to_regclass('"oauthAccessToken"') is not null then
					update "oauthAccessToken" set revoked = now() where "userId" = new.id and revoked is null;
				end if;
				if to_regclass('verifications') is not null then
					delete from verifications
					where (
						case when left(value, 1) = '{' then (value::jsonb)->>'type' = 'authorization_code' and (value::jsonb)->>'userId' = new.id else false end
					) or (
						(identifier like 'ponder:code-grant:%' or identifier like 'ponder:rt-grant:%' or identifier like 'ponder:at-grant:%')
						and value = any(removed_consents)
					);
				end if;
			end if;
			return new;
		end;
		$$ language plpgsql`;
	yield* sql`drop trigger if exists users_revoke_oauth_on_ban on users`;
	yield* sql`create trigger users_revoke_oauth_on_ban after update on users for each row execute function ponder_revoke_oauth_on_ban()`;
});

/**
 * Atomically invalidates all OAuth consents, refresh tokens, access tokens, and unredeemed
 * authorization codes for `userId` inside the caller's active Postgres transaction.
 */
export const revokeUserOAuthInTx = Effect.fn("AdminUsers.revokeUserOAuthInTx")(function* (sql: PgClient.PgClient, userId: string): Effect.fn.Return<void, SqlError> {
	const [tables] = yield* sql<{
		has_consent: boolean;
		has_refresh: boolean;
		has_access: boolean;
		has_verifications: boolean;
	}>`
		select
			to_regclass('"oauthConsent"') is not null as has_consent,
			to_regclass('"oauthRefreshToken"') is not null as has_refresh,
			to_regclass('"oauthAccessToken"') is not null as has_access,
			to_regclass('verifications') is not null as has_verifications`;
	let removedConsentIds: string[] = [];
	if (tables.has_consent) {
		const deleted = yield* sql<{ id: string }>`delete from "oauthConsent" where "userId" = ${userId} returning id`;
		removedConsentIds = deleted.map((row) => row.id);
	}
	if (tables.has_refresh) {
		yield* sql`update "oauthRefreshToken" set revoked = now() where "userId" = ${userId} and revoked is null`;
	}
	if (tables.has_access) {
		yield* sql`update "oauthAccessToken" set revoked = now() where "userId" = ${userId} and revoked is null`;
	}
	if (tables.has_verifications) {
		yield* sql`
			delete from verifications
			where case when left(value, 1) = '{' then (value::jsonb)->>'type' = 'authorization_code' and (value::jsonb)->>'userId' = ${userId} else false end`;
		if (removedConsentIds.length > 0) {
			yield* sql`
				delete from verifications
				where (identifier like 'ponder:code-grant:%' or identifier like 'ponder:rt-grant:%' or identifier like 'ponder:at-grant:%')
					and value = any(${removedConsentIds})`;
		}
	}
});

export const setUserRoleInDb = Effect.fn("AdminUsers.setRole")(function* (
	sql: PgClient.PgClient,
	userId: string,
	role: Accounts.Role,
): Effect.fn.Return<ModerationOutcome, SqlError> {
	return yield* sql.withTransaction(
		Effect.gen(function* () {
			// Lock the target user row BEFORE taking the advisory lock to match Postgres UPDATE + BEFORE UPDATE trigger order.
			const before = yield* findModeratedUserForUpdate(sql, userId);
			if (Option.isNone(before)) return { status: "not_found" as const };
			if (role === "user" && isRoleAdmin(before.value.role)) {
				yield* lockAdminModeration(sql);
				const others = yield* countOtherActiveAdmins(sql, userId);
				if (others === 0) return { status: "last_admin" as const };
			}
			yield* sql`update users set role = ${role}, "updatedAt" = now() where id = ${userId}`;
			const after = yield* findModeratedUser(sql, userId);
			if (Option.isNone(after)) return { status: "not_found" as const };
			return { status: "ok" as const, diff: { before: before.value, after: after.value }, revokedSessions: [] };
		}),
	);
});

export const banUserInDb = Effect.fn("AdminUsers.ban")(function* (
	sql: PgClient.PgClient,
	input: { readonly userId: string; readonly reason: string; readonly days: number | null },
): Effect.fn.Return<ModerationOutcome, SqlError> {
	return yield* sql.withTransaction(
		Effect.gen(function* () {
			// Lock the target user row BEFORE taking the advisory lock to match Postgres UPDATE + BEFORE UPDATE trigger order.
			const before = yield* findModeratedUserForUpdate(sql, input.userId);
			if (Option.isNone(before)) return { status: "not_found" as const };
			if (isRoleAdmin(before.value.role)) {
				yield* lockAdminModeration(sql);
				const others = yield* countOtherActiveAdmins(sql, input.userId);
				if (others === 0) return { status: "last_admin" as const };
			}
			const banReason = input.reason.trim().length > 0 ? input.reason.trim() : null;
			const banExpires = input.days !== null ? new Date(Date.now() + input.days * 86_400_000) : null;
			yield* sql`update users set banned = true, "banReason" = ${banReason}, "banExpires" = ${banExpires}, "updatedAt" = now() where id = ${input.userId}`;
			const revokedSessions = yield* deleteUserSessions(sql, input.userId);
			yield* revokeUserOAuthInTx(sql, input.userId);
			const after = yield* findModeratedUser(sql, input.userId);
			if (Option.isNone(after)) return { status: "not_found" as const };
			return { status: "ok" as const, diff: { before: before.value, after: after.value }, revokedSessions };
		}),
	);
});

export const unbanUserInDb = Effect.fn("AdminUsers.unban")(function* (sql: PgClient.PgClient, userId: string): Effect.fn.Return<Option.Option<ModerationDiff>, SqlError> {
	return yield* sql.withTransaction(
		Effect.gen(function* () {
			const before = yield* findModeratedUser(sql, userId);
			if (Option.isNone(before)) return Option.none<ModerationDiff>();
			yield* sql`update users set banned = false, "banReason" = null, "banExpires" = null, "updatedAt" = now() where id = ${userId}`;
			const after = yield* findModeratedUser(sql, userId);
			return Option.map(after, (updated) => ({ before: before.value, after: updated }));
		}),
	);
});

export const revokeUserSessionsInDb = Effect.fn("AdminUsers.revokeSessions")(function* (
	sql: PgClient.PgClient,
	userId: string,
): Effect.fn.Return<Option.Option<readonly string[]>, SqlError> {
	return yield* sql.withTransaction(
		Effect.gen(function* () {
			// Lock the target user row first so concurrent ban + forced sign-out serialize cleanly without deadlocking.
			const existing = yield* findModeratedUserForUpdate(sql, userId);
			if (Option.isNone(existing)) return Option.none<readonly string[]>();
			const revokedSessions = yield* deleteUserSessions(sql, userId);
			yield* revokeUserOAuthInTx(sql, userId);
			return Option.some<readonly string[]>(revokedSessions);
		}),
	);
});
