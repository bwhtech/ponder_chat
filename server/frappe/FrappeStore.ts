import { createHash } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as Secrets from "../secrets/Secrets.ts";

/**
 * Frappe sites: each person's sign-in to each site (frappe_connections), and the sign-ins
 * in progress (frappe_sign_ins, 10 minutes). Every query is here.
 *
 * The tokens are one sealed value (secrets/Secrets.ts), bound to the person and the site:
 * copied to another row, it does not open. Only a hash of an OAuth state is kept.
 * Deleting a person deletes their rows.
 */

export type Tokens = {
	accessToken: string;
	refreshToken?: string;
	/** When the access token expires, in ms since the epoch. Absent when the site did not say. */
	expiresAt?: number;
};

const TokensJson = Schema.fromJsonString(Schema.Struct({ accessToken: Schema.String, refreshToken: Schema.optional(Schema.String), expiresAt: Schema.optional(Schema.Number) }));

/** What a sign-in in progress keeps: the PKCE verifier, and the callback it asked for. */
export type SignInSecret = { verifier: string; redirectUrl: string };
const SignInSecretJson = Schema.fromJsonString(Schema.Struct({ verifier: Schema.String, redirectUrl: Schema.String }));

export type Status = "connected" | "needs_sign_in";
export type Connection = { site: string; status: Status; sealed: string };

const Row = Schema.Struct({ site: Schema.String, status: Schema.Literals(["connected", "needs_sign_in"]), credentials: Schema.String });
const SignInRow = Schema.Struct({ site: Schema.String, secret: Schema.String, expires_at: Schema.Date });

const SIGN_IN_MINUTES = 10;
const hashState = (state: string) => createHash("sha256").update(state).digest("base64url");
const tokensContext = (userId: string, site: string) => `frappe_connections:${userId}:${site}:credentials`;
const signInContext = (stateHash: string) => `frappe_sign_ins:${stateHash}`;

export class FrappeStore extends Context.Service<
	FrappeStore,
	{
		/** Creates the two tables, and deletes the sign-ins that expired. Startup runs it. */
		readonly migrate: Effect.Effect<void, SqlError>;
		readonly listConnections: (userId: string) => Effect.Effect<Connection[], SqlError>;
		readonly getConnection: (userId: string, site: string) => Effect.Effect<Option.Option<Connection>, SqlError>;
		/** The connection's tokens. Fails with UnreadableSecret when the key changed. */
		readonly readTokens: (userId: string, connection: Connection) => Effect.Effect<Tokens, Secrets.UnreadableSecret>;
		/** A sign-in that worked. The connection is made, or connected again. */
		readonly saveTokens: (userId: string, site: string, tokens: Tokens) => Effect.Effect<void, SqlError | Secrets.UnreadableSecret>;
		/** Refreshed tokens. A connection deleted meanwhile stays deleted. */
		readonly replaceTokens: (userId: string, site: string, tokens: Tokens) => Effect.Effect<void, SqlError | Secrets.UnreadableSecret>;
		/** The site refused the tokens, or the refresh failed. */
		readonly markSignedOut: (userId: string, site: string) => Effect.Effect<void, SqlError>;
		/** False when there was nothing to delete. */
		readonly deleteConnection: (userId: string, site: string) => Effect.Effect<boolean, SqlError>;
		readonly saveSignIn: (state: string, userId: string, site: string, secret: SignInSecret) => Effect.Effect<void, SqlError | Secrets.UnreadableSecret>;
		/** Takes the sign-in out, so its state works once. None when it is unknown, expired, or someone else's. */
		readonly takeSignIn: (state: string, userId: string) => Effect.Effect<Option.Option<{ site: string; secret: SignInSecret }>, SqlError>;
	}
>()("ponder/frappe/FrappeStore") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const secrets = yield* Secrets.Secrets;

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists frappe_connections (
				user_id text not null references users (id) on delete cascade,
				site text not null,
				credentials text not null,
				status text not null default 'connected' check (status in ('connected', 'needs_sign_in')),
				created_at timestamptz not null default now(),
				updated_at timestamptz not null default now(),
				primary key (user_id, site)
			)`;
		yield* sql`
			create table if not exists frappe_sign_ins (
				state_hash text primary key,
				user_id text not null references users (id) on delete cascade,
				site text not null,
				secret text not null,
				expires_at timestamptz not null
			)`;
		yield* sql`delete from frappe_sign_ins where expires_at < now()`;
	});

	const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));
	const toConnection = (row: typeof Row.Type): Connection => ({ site: row.site, status: row.status, sealed: row.credentials });

	const listConnections = Effect.fn("FrappeStore.listConnections")(function* (userId: string) {
		const found = yield* sql`select site, status, credentials from frappe_connections where user_id = ${userId}`;
		const rows = yield* decodeRows(found).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return rows.map(toConnection);
	});

	const getConnection = Effect.fn("FrappeStore.getConnection")(function* (userId: string, site: string) {
		const found = yield* sql`select site, status, credentials from frappe_connections where user_id = ${userId} and site = ${site}`;
		const rows = yield* decodeRows(found).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(Option.fromNullishOr(rows[0]), toConnection);
	});

	// Not traced: opened for each call to the site, and the work is a few microseconds.
	const readTokens = Effect.fnUntraced(function* (userId: string, connection: Connection) {
		const json = yield* secrets.unseal(tokensContext(userId, connection.site), connection.sealed);
		return (yield* Schema.decodeUnknownEffect(TokensJson)(json).pipe(Effect.catchTags({ SchemaError: Effect.die }))) as Tokens;
	});

	const saveTokens = Effect.fn("FrappeStore.saveTokens")(function* (userId: string, site: string, tokens: Tokens) {
		const sealed = yield* secrets.seal(tokensContext(userId, site), JSON.stringify(tokens));
		yield* sql`
			insert into frappe_connections (user_id, site, credentials) values (${userId}, ${site}, ${sealed})
			on conflict (user_id, site) do update set credentials = excluded.credentials, status = 'connected', updated_at = now()`;
	});

	const replaceTokens = Effect.fn("FrappeStore.replaceTokens")(function* (userId: string, site: string, tokens: Tokens) {
		const sealed = yield* secrets.seal(tokensContext(userId, site), JSON.stringify(tokens));
		yield* sql`update frappe_connections set credentials = ${sealed}, updated_at = now() where user_id = ${userId} and site = ${site}`;
	});

	const markSignedOut = Effect.fn("FrappeStore.markSignedOut")(function* (userId: string, site: string) {
		yield* sql`update frappe_connections set status = 'needs_sign_in', updated_at = now() where user_id = ${userId} and site = ${site}`;
	});

	const deleteConnection = Effect.fn("FrappeStore.deleteConnection")(function* (userId: string, site: string) {
		const deleted = yield* sql`delete from frappe_connections where user_id = ${userId} and site = ${site} returning site`;
		return deleted.length > 0;
	});

	const saveSignIn = Effect.fn("FrappeStore.saveSignIn")(function* (state: string, userId: string, site: string, secret: SignInSecret) {
		const stateHash = hashState(state);
		const sealed = yield* secrets.seal(signInContext(stateHash), JSON.stringify(secret));
		yield* sql`delete from frappe_sign_ins where expires_at < now()`;
		yield* sql`
			insert into frappe_sign_ins (state_hash, user_id, site, secret, expires_at)
			values (${stateHash}, ${userId}, ${site}, ${sealed}, now() + make_interval(mins => ${SIGN_IN_MINUTES}))`;
	});

	const takeSignIn = Effect.fn("FrappeStore.takeSignIn")(function* (state: string, userId: string) {
		const stateHash = hashState(state);
		const [found] = yield* sql`delete from frappe_sign_ins where state_hash = ${stateHash} and user_id = ${userId} returning site, secret, expires_at`;
		if (!found) return Option.none<{ site: string; secret: SignInSecret }>();
		const row = yield* Schema.decodeUnknownEffect(SignInRow)(found).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		if (row.expires_at.getTime() < (yield* Clock.currentTimeMillis)) return Option.none<{ site: string; secret: SignInSecret }>();
		return yield* secrets.unseal(signInContext(stateHash), row.secret).pipe(
			Effect.flatMap((json) => Schema.decodeUnknownEffect(SignInSecretJson)(json)),
			Effect.map((secret) => Option.some({ site: row.site, secret: secret as SignInSecret })),
			Effect.catchTags({ UnreadableSecret: () => Effect.succeed(Option.none<{ site: string; secret: SignInSecret }>()), SchemaError: Effect.die }),
		);
	});

	return FrappeStore.of({ migrate, listConnections, getConnection, readTokens, saveTokens, replaceTokens, markSignedOut, deleteConnection, saveSignIn, takeSignIn });
});

export const layer = Layer.effect(FrappeStore, make);
