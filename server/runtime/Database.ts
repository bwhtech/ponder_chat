import * as PgClient from "@effect/sql-pg/PgClient";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { isSqlError, type SqlError } from "effect/sql/SqlError";
import * as PonderConfig from "../config.ts";

/**
 * Ponder's Postgres for Effect code: one pool, `PgClient` (which is also `SqlClient`),
 * through @effect/sql-pg's own Postgres protocol. docs/effect.md, "Database", says why
 * this client and what differs from postgres.js.
 *
 * A 25-connection pool with a 30-second connect timeout (leaving headroom under Postgres's
 * max_connections = 100 alongside Workflow's 35, Better Auth's 5, and the dedicated worker
 * advisory-lock connection in startup.ts). Connections open when a query needs one, so the
 * layer builds with Postgres down, as the old pool did. Notices ("already exists, skipping"
 * from the migrations) are dropped by the client, as `onnotice: () => {}` did.
 *
 * The only pool of the server's own code (better-auth and Workflow keep theirs).
 */
export const layer = Layer.unwrap(
	Effect.gen(function* () {
		const config = yield* PonderConfig.PonderConfig;
		return PgClient.layer({
			url: Option.getOrUndefined(config.databaseUrl),
			maxConnections: 25,
			connectTimeout: Duration.seconds(30),
			// postgres.js read a row of any size, and a thread's messages are one jsonb value
			// that can pass the client's default of 16 MiB. Postgres caps a value at 1 GiB.
			maxMessageSize: 1024 * 1024 * 1024,
		});
	}),
);

/** One round trip to the database. */
export const ping = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	yield* sql`select 1`;
});

/**
 * `ping`, answered within `limit`, for /health. Interrupting a query waits for the
 * client to cancel it on the server, which takes seconds on a hung connection. So the
 * ping runs in a fiber of its own, the answer waits only for `limit`, and a ping still
 * running then is stopped in the background.
 */
export const pingWithin = Effect.fn("Database.pingWithin")(function* (limit: Duration.Input) {
	const fiber = yield* Effect.forkDetach(ping);
	return yield* Fiber.join(fiber).pipe(
		Effect.timeout(limit),
		Effect.onError(() => Effect.forkDetach(Fiber.interrupt(fiber))),
	);
});

/**
 * The Postgres code of a failed query, such as "42P01" (no such table): postgres.js had it
 * on the error, the Effect client has it on the reason's cause (docs/effect.md, "Database").
 */
export function pgCode(error: SqlError): string | undefined {
	const cause = error.reason.cause;
	return Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code) ? cause.code : undefined;
}

/**
 * A failed query's message as Postgres or the socket gave it, for a log line. The
 * error's own message is the client's ("PgConnection: Query failed"); postgres.js printed Postgres's.
 */
export function sqlMessage(error: SqlError): string {
	const cause = error.reason.cause;
	return Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message) ? cause.message : error.message;
}

/**
 * A failure's text for a log line: Postgres's own message for a SqlError (sqlMessage), else
 * the error's message, else the value. What `error instanceof Error ? error.message : error` printed.
 */
export function problem(error: unknown): unknown {
	if (isSqlError(error)) return sqlMessage(error);
	return error instanceof Error ? error.message : error;
}

/**
 * A statement's rows, decoded with the row's schema, for a one-off query that is not worth an
 * SqlSchema request. A row that does not decode is a bug: a defect.
 */
export const decodeRows =
	<T, E>(row: Schema.Codec<T, E>) =>
	<Err, R>(statement: Effect.Effect<ReadonlyArray<unknown>, Err, R>) =>
		Effect.flatMap(statement, (rows) => Effect.orDie(Schema.decodeUnknownEffect(Schema.Array(row))(rows)));
