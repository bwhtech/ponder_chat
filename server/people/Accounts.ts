import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import { onboarding } from "./onboarding.ts";

/**
 * People with an account: Better Auth's `users` (auth/Auth.ts), read and changed here
 * for what Ponder itself needs.
 *
 * Admins are people whose role is "admin". The role is a column of `users` from Better
 * Auth's admin plugin; everyone else is "user". scripts/admin.ts grants and revokes it
 * straight in the database, because a terminal has no admin session.
 */
export type Role = "admin" | "user";

const RoleRow = Schema.Struct({ role: Schema.NullOr(Schema.String) });
const IdRow = Schema.Struct({ id: Schema.String });
const EmailRow = Schema.Struct({ email: Schema.String });
const AdminRow = Schema.Struct({ email: Schema.String, role: Schema.String, created_at: Schema.Date });

export type AdminRow = typeof AdminRow.Type;

const PersonRow = Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String });

/** A person in the people picker (GET /api/people). */
export type PersonRow = typeof PersonRow.Type;

/** Live account status read from Postgres for unified HTTP + MCP authorization. */
export type AccountStatus = {
	readonly id: string;
	readonly email: string;
	readonly name: string;
	readonly role: Role;
	readonly banned: boolean;
};

const AccountStatusRow = Schema.Struct({
	id: Schema.String,
	email: Schema.String,
	name: Schema.NullOr(Schema.String),
	role: Schema.NullOr(Schema.String),
	banned: Schema.NullOr(Schema.Boolean),
	ban_expires: Schema.NullOr(Schema.Date),
});

export class Accounts extends Context.Service<
	Accounts,
	{
		readonly onboarding: ReturnType<typeof onboarding>;
		/** The person's role, read from the database: the session in the cookie can be five minutes old. */
		readonly roleOf: (userId: string) => Effect.Effect<Role, SqlError>;
		readonly isAdmin: (userId: string) => Effect.Effect<boolean, SqlError>;
		/** Live account identity, role, and active ban state from Postgres; none when no account exists. */
		readonly statusOf: (userId: string) => Effect.Effect<Option.Option<AccountStatus>, SqlError>;
		/** False when the email has no account yet. */
		readonly setRole: (email: string, role: Role) => Effect.Effect<boolean, SqlError>;
		/** The admins, by email, oldest account first (scripts/admin.ts). */
		readonly listAdmins: Effect.Effect<ReadonlyArray<AdminRow>, SqlError>;
		/** Whether someone has an account, by user id or by email. */
		readonly hasAccount: (idOrEmail: string) => Effect.Effect<boolean, SqlError>;
		/** The person's email; none when there is no such account. */
		readonly emailOf: (userId: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** The person's email only when their account is active (not banned). */
		readonly activeEmailOf: (userId: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** The account of an email; none before the person's first sign-in. */
		readonly idOfEmail: (email: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/**
		 * People whose name or email has the text, without case, by name: at most 20. Any
		 * signed-in person may search: everyone in the organisation sees everyone. Blocked
		 * people are left out. An empty text gives the first 20.
		 */
		readonly search: (text: string) => Effect.Effect<ReadonlyArray<PersonRow>, SqlError>;
	}
>()("ponder/people/Accounts") {}

/** Better Auth keeps several roles as "admin,user", so "admin" wins if it is one of them. */
/** A LIKE pattern that finds the text anywhere, as it is: % and _ in it are not wildcards. */
export const containsPattern = (text: string) => `%${text.trim().replace(/[\\%_]/g, (special) => `\\${special}`)}%`;

/** Exact ASCII whitespace set matching SQL btrim(r, chr(32)||chr(9)||chr(10)||chr(13)||chr(12)||chr(11)). */
const ROLE_EDGE_WHITESPACE = /^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g;

export const roleFrom = (role: string | null): Role => ((role ?? "").split(",").some((one) => one.replace(ROLE_EDGE_WHITESPACE, "") === "admin") ? "admin" : "user");

function queriesFor(sql: PgClient.PgClient) {
	return {
		findRole: SqlSchema.findOneOption({
			Request: Schema.String,
			Result: RoleRow,
			execute: (userId) => sql`select role from users where id = ${userId}`,
		}),
		findStatus: SqlSchema.findOneOption({
			Request: Schema.String,
			Result: AccountStatusRow,
			execute: (userId) => sql`select id, email, name, role, banned, "banExpires" as ban_expires from users where id = ${userId}`,
		}),
		findAdmins: SqlSchema.findAll({
			Request: Schema.Void,
			Result: AdminRow,
			execute: () => sql`
				select email, role, "createdAt" as created_at from users
				where exists (select 1 from unnest(string_to_array(coalesce(role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
				order by "createdAt"`,
		}),
		findEmail: SqlSchema.findOneOption({
			Request: Schema.String,
			Result: EmailRow,
			execute: (userId) => sql`select email from users where id = ${userId}`,
		}),
		findActiveEmail: SqlSchema.findOneOption({
			Request: Schema.String,
			Result: EmailRow,
			execute: (userId) => sql`select email from users where id = ${userId} and banned is not true`,
		}),
		findId: SqlSchema.findOneOption({
			Request: Schema.String,
			Result: IdRow,
			execute: (email) => sql`select id from users where lower(email) = ${email}`,
		}),
		findPeople: SqlSchema.findAll({
			Request: Schema.String,
			Result: PersonRow,
			execute: (pattern) => sql`
				select id, coalesce(name, '') as name, email from users
				where (name ilike ${pattern} escape '\\' or email ilike ${pattern} escape '\\') and banned is not true
				order by lower(coalesce(name, '')), lower(email) limit 20`,
		}),
	};
}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const { findRole, findStatus, findAdmins, findEmail, findActiveEmail, findId, findPeople } = queriesFor(sql);

	const roleOf = Effect.fn("Accounts.roleOf")(function* (userId: string) {
		const row = yield* findRole(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return roleFrom(Option.match(row, { onNone: () => null, onSome: (found) => found.role }));
	});

	const isAdmin = Effect.fn("Accounts.isAdmin")(function* (userId: string) {
		return (yield* roleOf(userId)) === "admin";
	});

	const statusOf = Effect.fn("Accounts.statusOf")(function* (userId: string) {
		const row = yield* findStatus(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		if (Option.isNone(row)) return Option.none<AccountStatus>();
		const found = row.value;
		const banActive = found.banned === true && (found.ban_expires === null || found.ban_expires.getTime() > Date.now());
		return Option.some<AccountStatus>({
			id: found.id,
			email: found.email,
			name: found.name ?? "",
			role: roleFrom(found.role),
			banned: banActive,
		});
	});

	const setRole = Effect.fn("Accounts.setRole")(function* (email: string, role: Role) {
		const rows = yield* sql`update users set role = ${role}, "updatedAt" = now() where lower(email) = ${email.trim().toLowerCase()} returning id`;
		return rows.length > 0;
	});

	const listAdmins = findAdmins(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }), Effect.withSpan("Accounts.listAdmins"));

	const hasAccount = Effect.fn("Accounts.hasAccount")(function* (idOrEmail: string) {
		const rows = yield* sql`select 1 from users where id = ${idOrEmail} or lower(email) = ${idOrEmail.toLowerCase()}`;
		return rows.length > 0;
	});

	const emailOf = Effect.fn("Accounts.emailOf")(function* (userId: string) {
		const row = yield* findEmail(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found) => found.email);
	});

	const activeEmailOf = Effect.fn("Accounts.activeEmailOf")(function* (userId: string) {
		const row = yield* findActiveEmail(userId).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found) => found.email);
	});

	const idOfEmail = Effect.fn("Accounts.idOfEmail")(function* (email: string) {
		const row = yield* findId(email.trim().toLowerCase()).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found) => found.id);
	});

	const search = Effect.fn("Accounts.search")(function* (text: string) {
		return yield* findPeople(containsPattern(text)).pipe(Effect.catchTags({ SchemaError: Effect.die }));
	});

	return Accounts.of({ onboarding: onboarding(sql), roleOf, isAdmin, statusOf, setRole, listAdmins, hasAccount, emailOf, activeEmailOf, idOfEmail, search });
});

export const layer = Layer.effect(Accounts, make);
