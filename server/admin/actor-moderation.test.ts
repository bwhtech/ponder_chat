import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schedule from "effect/Schedule";
import * as SqlError from "effect/sql/SqlError";
import * as Auth from "../auth/Auth.ts";
import { banUserInDb, installAdminModerationTriggers, revokeUserSessionsInDb, setUserRoleInDb } from "../auth/admin-users.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Models from "../models/Models.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import * as Database from "../runtime/Database.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as ToolPolicy from "../tools/ToolPolicy.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import { expected } from "../test-json.ts";
import { base as TEST_DB, USERS_TABLE } from "../workspaces/test-env.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";

const actor: AdminActions.Actor = { id: "admin-1", email: "boss@acme.test" };

type UserRecord = {
	id: string;
	email: string;
	role: string | null;
	banned: boolean | null;
	banReason: string | null;
	banExpires: Date | null;
};

type SessionRecord = { id: string; userId: string };
type ConsentRecord = { id: string; userId: string };

function countActiveAdminsExcluding(users: Map<string, UserRecord>, excludeId: string): number {
	const now = Date.now();
	return [...users.values()].filter((u) => {
		if (u.id === excludeId) return false;
		const isAdmin = (u.role ?? "").split(",").some((part) => part.trim() === "admin");
		if (!isAdmin) return false;
		const banActive = u.banned === true && (u.banExpires === null || u.banExpires.getTime() > now);
		return !banActive;
	}).length;
}

function updateUsersTable(users: Map<string, UserRecord>, query: string, values: unknown[]): void {
	if (query.startsWith("update users set role =")) {
		const user = users.get(String(values[1]));
		if (user) user.role = String(values[0]);
		return;
	}
	if (query.startsWith("update users set banned = true")) {
		const user = users.get(String(values[2]));
		if (user) {
			user.banned = true;
			user.banReason = (values[0] as string | null) ?? null;
			user.banExpires = (values[1] as Date | null) ?? null;
		}
		return;
	}
	const user = users.get(String(values[0]));
	if (user) {
		user.banned = false;
		user.banReason = null;
		user.banExpires = null;
	}
}

function deleteMatching<T extends { id: string; userId: string }>(rows: T[], userId: string): { id: string }[] {
	const removed: { id: string }[] = [];
	for (let i = rows.length - 1; i >= 0; i -= 1) {
		const row = rows.at(i);
		if (row !== undefined && row.userId === userId) {
			removed.push({ id: row.id });
			rows.splice(i, 1);
		}
	}
	return removed;
}

type FakeDbOptions = { users: UserRecord[]; sessions?: SessionRecord[]; consents?: ConsentRecord[]; failOAuthTx?: boolean };

/** In-memory transactional PgClient supporting rollback on OAuth revocation failure. */
function fakeSql(options: FakeDbOptions) {
	const users = new Map<string, UserRecord>(options.users.map((u) => [u.id, { ...u }]));
	const sessions = [...(options.sessions ?? [])];
	const consents = [...(options.consents ?? [])];
	const oauthRevokedUsers: string[] = [];
	let locks = 0;

	const runOAuthQuery = (query: string, values: unknown[]): unknown[] | null => {
		if (query.includes("to_regclass")) {
			return [{ has_consent: true, has_refresh: true, has_access: true, has_verifications: true }];
		}
		if (query.startsWith('delete from "oauthconsent"')) {
			if (options.failOAuthTx === true) {
				throw new SqlError.SqlError({
					reason: new SqlError.ConnectionError({ cause: new Error("oauth table unavailable"), message: "oauth table unavailable" }),
				});
			}
			const userId = String(values[0]);
			const removed = deleteMatching(consents, userId);
			oauthRevokedUsers.push(userId);
			return removed;
		}
		if (query.startsWith('update "oauthrefreshtoken"') || query.startsWith('update "oauthaccesstoken"') || query.startsWith("delete from verifications")) {
			return [];
		}
		return null;
	};

	const runTag = (strings: TemplateStringsArray, ...values: unknown[]): Effect.Effect<unknown[], SqlError.SqlError> =>
		Effect.try({
			try: () => {
				const query = strings.join("?").replace(/\s+/g, " ").trim().toLowerCase();
				const oauthRes = runOAuthQuery(query, values);
				if (oauthRes !== null) return oauthRes;
				if (query.includes("pg_advisory_xact_lock")) {
					locks += 1;
					return [{ pg_advisory_xact_lock: "" }];
				}
				if (query.startsWith("select id, email, role, banned")) {
					const found = users.get(String(values[0]));
					return found ? [{ ...found }] : [];
				}
				if (query.startsWith("select count(*)::int as count from users")) {
					return [{ count: countActiveAdminsExcluding(users, String(values[0])) }];
				}
				if (query.startsWith("update users set")) {
					updateUsersTable(users, query, values);
					return [];
				}
				if (query.startsWith("delete from sessions where")) {
					return deleteMatching(sessions, String(values[0]));
				}
				throw new Error(`Unexpected SQL in actor-moderation.test.ts: ${query}`);
			},
			catch: (cause) =>
				cause instanceof SqlError.SqlError
					? cause
					: new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause, message: cause instanceof Error ? cause.message : String(cause) }) }),
		});

	const withTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
		Effect.suspend(() => {
			const snapUsers = new Map([...users.entries()].map(([k, v]) => [k, { ...v }]));
			const snapSessions = sessions.map((s) => ({ ...s }));
			const snapConsents = consents.map((c) => ({ ...c }));
			return effect.pipe(
				Effect.onError(() =>
					Effect.sync(() => {
						users.clear();
						for (const [k, v] of snapUsers) users.set(k, v);
						sessions.splice(0, sessions.length, ...snapSessions);
						consents.splice(0, consents.length, ...snapConsents);
					}),
				),
			);
		});

	const client = Object.assign(runTag, { withTransaction });
	return { client: client as unknown as PgClient.PgClient, users, sessions, consents, oauthRevokedUsers, getLocks: () => locks };
}

const unused = <I, S>(tag: Context.Key<I, S>) => Layer.succeed(tag, expected<S>({}));

function harness(options: FakeDbOptions) {
	const db = fakeSql(options);
	const events: AdminEvents.AdminEvent[] = [];
	const forgottenUsers: string[] = [];
	const forgottenSessions: { sessionId: string; userId?: string }[] = [];

	const deps = Layer.mergeAll(
		Layer.succeed(PgClient.PgClient, db.client),
		Layer.succeed(Branding.Branding, expected<Branding.Branding["Service"]>({ appName: Effect.succeed("Acme Chat") })),
		Layer.succeed(
			AdminEvents.AdminEvents,
			expected<AdminEvents.AdminEvents["Service"]>({
				record: (event: AdminEvents.AdminEvent) => Effect.sync(() => void events.push(event)),
			}),
		),
		Layer.succeed(
			Auth.Auth,
			expected<Auth.Auth["Service"]>({
				forgetUser: (id: string) => Effect.sync(() => void forgottenUsers.push(id)),
				forgetSession: (sessionId: string, userId?: string) => Effect.sync(() => void forgottenSessions.push({ sessionId, userId })),
			}),
		),
		unused(Accounts.Accounts),
		unused(Invites.Invites),
		unused(Credits.Credits),
		unused(ExtraCredits.ExtraCredits),
		unused(Settings.Settings),
		unused(SignInProviders.SignInProviders),
		unused(OpenRouterKey.OpenRouterKey),
		unused(Models.Models),
		unused(EmailSettings.EmailSettings),
		unused(Mailer.Mailer),
		unused(AdminReports.AdminReports),
		unused(Skills.Skills),
		unused(ToolRegistry.ToolRegistry),
		unused(ToolPolicy.ToolPolicy),
	);
	const layer = AdminActions.layer.pipe(Layer.provide(deps));

	return { layer, db, events, forgottenUsers, forgottenSessions };
}

const ADMIN_1: UserRecord = { id: "admin-1", email: "boss@acme.test", role: "admin", banned: false, banReason: null, banExpires: null };
const ADMIN_2: UserRecord = { id: "admin-2", email: "lead@acme.test", role: "admin", banned: false, banReason: null, banExpires: null };
const BANNED_ADMIN: UserRecord = { id: "admin-banned", email: "old@acme.test", role: "admin", banned: true, banReason: "left", banExpires: null };
const MEMBER: UserRecord = { id: "user-1", email: "may@acme.test", role: "user", banned: false, banReason: null, banExpires: null };

describe("actor-moderation", () => {
	it.effect("refuses demoting the last active admin even when another admin is banned", () =>
		Effect.gen(function* () {
			const h = harness({ users: [ADMIN_1, BANNED_ADMIN] });
			const exit = yield* Effect.exit(AdminActions.AdminActions.use((actions) => actions.setRoleByActor(actor, "admin-1", "user")).pipe(Effect.provide(h.layer)));
			if (!Exit.isFailure(exit)) return assert.fail("expected LastAdmin failure");
			const error = Cause.squash(exit.cause);
			assert.instanceOf(error, AdminActions.LastAdmin);
			assert.include(error.message, "Acme Chat");
			assert.strictEqual(h.db.users.get("admin-1")?.role, "admin");
			assert.isAbove(h.db.getLocks(), 0);
		}),
	);

	it.effect("demotes an admin when another active admin exists, evicting cache and recording audit", () =>
		Effect.gen(function* () {
			const h = harness({ users: [ADMIN_1, ADMIN_2] });
			yield* AdminActions.AdminActions.use((actions) => actions.setRoleByActor(actor, "admin-2", "user")).pipe(Effect.provide(h.layer));
			assert.strictEqual(h.db.users.get("admin-2")?.role, "user");
			assert.deepStrictEqual(h.forgottenUsers, ["admin-2"]);
			assert.strictEqual(h.events[0]?.action, "set-role");
			assert.deepStrictEqual(h.events[0]?.before, { role: "admin" });
			assert.deepStrictEqual(h.events[0]?.after, { role: "user" });
		}),
	);

	it.effect("refuses self-ban and refuses banning the last active admin", () =>
		Effect.gen(function* () {
			const h1 = harness({ users: [ADMIN_1, ADMIN_2] });
			const selfExit = yield* Effect.exit(
				AdminActions.AdminActions.use((actions) => actions.banByActor(actor, { userId: "admin-1", reason: "", days: null })).pipe(Effect.provide(h1.layer)),
			);
			if (!Exit.isFailure(selfExit)) return assert.fail("expected AuthRefused failure");
			const selfErr = Cause.squash(selfExit.cause);
			assert.instanceOf(selfErr, Auth.AuthRefused);
			assert.strictEqual(selfErr.status, 400);

			const h2 = harness({ users: [{ ...ADMIN_1, banned: true }, ADMIN_2] });
			const lastExit = yield* Effect.exit(
				AdminActions.AdminActions.use((actions) => actions.banByActor(actor, { userId: "admin-2", reason: "policy", days: null })).pipe(Effect.provide(h2.layer)),
			);
			if (!Exit.isFailure(lastExit)) return assert.fail("expected LastAdmin failure");
			assert.instanceOf(Cause.squash(lastExit.cause), AdminActions.LastAdmin);
			assert.strictEqual(h2.db.users.get("admin-2")?.banned, false);
		}),
	);

	it.effect("bans a member, commits session + OAuth revocation atomically, fires back-channel invalidations, and audits", () =>
		Effect.gen(function* () {
			const h = harness({
				users: [ADMIN_1, MEMBER],
				sessions: [
					{ id: "sess-a", userId: "user-1" },
					{ id: "sess-b", userId: "admin-1" },
				],
				consents: [{ id: "con-1", userId: "user-1" }],
			});
			yield* AdminActions.AdminActions.use((actions) => actions.banByActor(actor, { userId: "user-1", reason: "  policy violation  ", days: 7 })).pipe(Effect.provide(h.layer));
			const updated = h.db.users.get("user-1");
			assert.strictEqual(updated?.banned, true);
			assert.strictEqual(updated?.banReason, "policy violation");
			assert.isNotNull(updated?.banExpires);
			assert.deepStrictEqual(h.db.sessions, [{ id: "sess-b", userId: "admin-1" }]);
			assert.deepStrictEqual(h.db.consents, []);
			assert.deepStrictEqual(h.db.oauthRevokedUsers, ["user-1"]);
			assert.deepStrictEqual(h.forgottenSessions, [{ sessionId: "sess-a", userId: "user-1" }]);
			assert.deepStrictEqual(h.forgottenUsers, ["user-1"]);
			assert.strictEqual(h.events[0]?.action, "ban-user");
		}),
	);

	it.effect("rolls back ban and sign-out atomically if transactional OAuth invalidation fails", () =>
		Effect.gen(function* () {
			const h = harness({
				users: [ADMIN_1, MEMBER],
				sessions: [{ id: "sess-1", userId: "user-1" }],
				consents: [{ id: "con-1", userId: "user-1" }],
				failOAuthTx: true,
			});
			const banExit = yield* Effect.exit(
				AdminActions.AdminActions.use((actions) => actions.banByActor(actor, { userId: "user-1", reason: "", days: null })).pipe(Effect.provide(h.layer)),
			);
			assert.isTrue(Exit.isFailure(banExit));
			// Transaction rolled back: user is NOT banned and session/consent remain intact until retry succeeds.
			assert.strictEqual(h.db.users.get("user-1")?.banned, false);
			assert.strictEqual(h.db.sessions.length, 1);
			assert.strictEqual(h.events.length, 0);

			const signOutExit = yield* Effect.exit(AdminActions.AdminActions.use((actions) => actions.signOutByActor(actor, "user-1")).pipe(Effect.provide(h.layer)));
			assert.isTrue(Exit.isFailure(signOutExit));
			assert.strictEqual(h.db.sessions.length, 1);
		}),
	);

	it.effect("unbans a user, signs out sessions + OAuth atomically, and reports NoOne for unknown targets", () =>
		Effect.gen(function* () {
			const bannedMember: UserRecord = { ...MEMBER, banned: true, banReason: "temp", banExpires: new Date(Date.now() + 60_000) };
			const h = harness({
				users: [ADMIN_1, bannedMember],
				sessions: [{ id: "sess-9", userId: "user-1" }],
				consents: [{ id: "con-9", userId: "user-1" }],
			});

			yield* AdminActions.AdminActions.use((actions) => actions.unbanByActor(actor, "user-1")).pipe(Effect.provide(h.layer));
			assert.strictEqual(h.db.users.get("user-1")?.banned, false);
			assert.isNull(h.db.users.get("user-1")?.banReason);
			assert.strictEqual(h.events[0]?.action, "unban-user");

			yield* AdminActions.AdminActions.use((actions) => actions.signOutByActor(actor, "user-1")).pipe(Effect.provide(h.layer));
			assert.deepStrictEqual(h.db.sessions, []);
			assert.deepStrictEqual(h.db.consents, []);
			assert.deepStrictEqual(h.forgottenSessions, [{ sessionId: "sess-9", userId: "user-1" }]);
			assert.strictEqual(h.events[1]?.action, "revoke-user-sessions");

			const missingExit = yield* Effect.exit(AdminActions.AdminActions.use((actions) => actions.signOutByActor(actor, "ghost")).pipe(Effect.provide(h.layer)));
			if (!Exit.isFailure(missingExit)) return assert.fail("expected NoOne failure");
			assert.instanceOf(Cause.squash(missingExit.cause), AdminActions.NoOne);
		}),
	);
});

const HAS_TEST_DB = TEST_DB !== undefined && TEST_DB.length > 0;

describe.skipIf(!HAS_TEST_DB)("actor-moderation concurrency on Postgres", () => {
	const schema = `test_actor_mod_${process.pid}_${Date.now()}`;
	const dbUrl = TEST_DB !== undefined && TEST_DB.length > 0 ? `${TEST_DB}${TEST_DB.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema},public`)}` : "";
	const runtime = ManagedRuntime.make(
		Database.layer.pipe(
			Layer.provide(
				PonderConfig.layerFromEnv({
					DATABASE_URL: dbUrl,
					BETTER_AUTH_SECRET: "test-secret-for-actor-moderation-0123456789",
					PONDER_HOSTS: "localhost:3500",
				}),
			),
		),
	);

	beforeAll(async () => {
		await runtime.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql.unsafe(`create schema ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				yield* sql.unsafe(`create table sessions (id text primary key, "userId" text not null)`);
				yield* sql.unsafe(`create table "oauthConsent" (id text primary key, "userId" text not null, "clientId" text not null)`);
				yield* sql.unsafe(`create table "oauthRefreshToken" (id text primary key, "userId" text not null, revoked timestamptz)`);
				yield* sql.unsafe(`create table "oauthAccessToken" (id text primary key, "userId" text not null, revoked timestamptz)`);
				yield* sql.unsafe(`create table verifications (id text primary key, identifier text not null, value text not null)`);
				yield* installAdminModerationTriggers(sql);
			}),
		);
	});

	afterAll(async () => {
		try {
			await runtime.runPromise(PgClient.PgClient.use((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`)));
		} finally {
			await runtime.dispose();
		}
	});

	const waitBlocked = (sql: PgClient.PgClient, holderPid: number, count: number) =>
		sql<{ n: number }>`
			with recursive blocked(pid) as (
				select ${holderPid}::int
				union
				select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
			)
			select (count(*) - 1)::int as n from blocked`.pipe(
			Effect.map((rows) => rows[0]?.n ?? 0),
			Effect.repeat({ until: (n) => n >= count, schedule: Schedule.spaced("10 millis") }),
			Effect.timeout("10 seconds"),
			Effect.orDie,
		);

	it("serializes concurrent admin demotion and ban so at least one active admin always remains", async () => {
		await runtime.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`delete from "oauthConsent"`;
				yield* sql`delete from users`;
				yield* sql`insert into users (id, name, email, role, banned) values ('a1', 'A1', 'a1@test', 'admin', false), ('a2', 'A2', 'a2@test', 'admin', false)`;
				yield* sql`insert into "oauthConsent" (id, "userId", "clientId") values ('c-a2', 'a2', 'claude')`;

				// Hold the admin-moderation advisory lock in tx1, queue both a demotion of a1 and a ban of a2 behind it, then release.
				const pid = yield* Deferred.make<number>();
				const release = yield* Deferred.make<void>();
				const holder = yield* Effect.forkChild(
					sql.withTransaction(
						Effect.gen(function* () {
							yield* sql`select pg_advisory_xact_lock(hashtext('ponder:admin-moderation'))`;
							const [me] = yield* sql<{ pid: number }>`select pg_backend_pid() as pid`;
							yield* Deferred.succeed(pid, me.pid);
							yield* Deferred.await(release);
						}),
					),
				);
				const holderPid = yield* Deferred.await(pid);

				const demoteA1 = yield* Effect.forkChild(setUserRoleInDb(sql, "a1", "user"));
				const banA2 = yield* Effect.forkChild(banUserInDb(sql, { userId: "a2", reason: "race", days: null }));
				yield* waitBlocked(sql, holderPid, 2).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
				yield* Fiber.join(holder);

				const [r1, r2] = yield* Effect.all([Fiber.join(demoteA1), Fiber.join(banA2)]);
				const statuses = [r1.status, r2.status].sort();
				assert.deepStrictEqual(statuses, ["last_admin", "ok"]);

				const activeAdmins = yield* sql<{ id: string }>`select id from users where role = 'admin' and banned is not true`;
				assert.strictEqual(activeAdmins.length, 1);
			}),
		);
	});

	it("triggers serialize browser UPDATE against MCP moderation and atomically revoke OAuth on ban", async () => {
		await runtime.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`delete from verifications`;
				yield* sql`delete from "oauthAccessToken"`;
				yield* sql`delete from "oauthRefreshToken"`;
				yield* sql`delete from "oauthConsent"`;
				yield* sql`delete from users`;
				yield* sql`insert into users (id, name, email, role, banned) values ('b1', 'B1', 'b1@test', 'admin', false), ('b2', 'B2', 'b2@test', 'admin', false)`;
				yield* sql`insert into "oauthConsent" (id, "userId", "clientId") values ('c-b1', 'b1', 'claude'), ('c-b2', 'b2', 'claude')`;
				yield* sql`insert into "oauthRefreshToken" (id, "userId") values ('rt-b2', 'b2')`;
				yield* sql`insert into verifications (id, identifier, value) values ('v-b2', 'ponder:rt-grant:hash', 'c-b2')`;

				// Direct SQL UPDATE (simulating Better Auth browser /admin/ban-user) races with MCP setUserRoleInDb.
				const pid = yield* Deferred.make<number>();
				const release = yield* Deferred.make<void>();
				const holder = yield* Effect.forkChild(
					sql.withTransaction(
						Effect.gen(function* () {
							yield* sql`select pg_advisory_xact_lock(hashtext('ponder:admin-moderation'))`;
							const [me] = yield* sql<{ pid: number }>`select pg_backend_pid() as pid`;
							yield* Deferred.succeed(pid, me.pid);
							yield* Deferred.await(release);
						}),
					),
				);
				const holderPid = yield* Deferred.await(pid);

				const browserBanB2 = yield* Effect.forkChild(Effect.exit(sql`update users set banned = true where id = 'b2'`));
				const mcpDemoteB1 = yield* Effect.forkChild(setUserRoleInDb(sql, "b1", "user"));
				yield* waitBlocked(sql, holderPid, 2).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
				yield* Fiber.join(holder);

				const [browserExit, mcpRes] = yield* Effect.all([Fiber.join(browserBanB2), Fiber.join(mcpDemoteB1)]);
				const activeAdmins = yield* sql<{ id: string }>`select id from users where role = 'admin' and banned is not true`;
				assert.strictEqual(activeAdmins.length, 1);
				if (Exit.isSuccess(browserExit)) {
					// Browser ban won: MCP demotion saw last_admin AND b2's OAuth grants were revoked atomically by trigger.
					assert.strictEqual(mcpRes.status, "last_admin");
					const consents = yield* sql<{ id: string }>`select id from "oauthConsent" where "userId" = 'b2'`;
					const refresh = yield* sql<{ revoked: Date | null }>`select revoked from "oauthRefreshToken" where id = 'rt-b2'`;
					const bindings = yield* sql<{ id: string }>`select id from verifications where id = 'v-b2'`;
					assert.deepStrictEqual(consents, []);
					assert.isNotNull(refresh[0]?.revoked);
					assert.deepStrictEqual(bindings, []);
				} else {
					// MCP demotion won: browser ban rolled back with LAST_ADMIN and b2's consent remained untouched.
					assert.strictEqual(mcpRes.status, "ok");
					const consents = yield* sql<{ id: string }>`select id from "oauthConsent" where "userId" = 'b2'`;
					assert.strictEqual(consents.length, 1);
				}
			}),
		);
	});

	it("matches JS whitespace trimming on roles and serializes same-user ban + forced sign-out without deadlocking", async () => {
		await runtime.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`delete from sessions`;
				yield* sql`delete from "oauthConsent"`;
				yield* sql`delete from users`;
				// 'a d m i n' and '\ufeffadmin' (BOM) are NOT admin in either JS roleFrom or SQL btrim; '\tadmin\n' IS admin in both.
				yield* sql`insert into users (id, name, email, role, banned) values ('real-admin', 'Real', 'real@test', 'admin', false), ('fake-admin', 'Fake', 'fake@test', 'a d m i n', false), ('bom-admin', 'Bom', 'bom@test', ${"\ufeffadmin"}, false)`;
				const demoteRes = yield* setUserRoleInDb(sql, "real-admin", "user");
				assert.strictEqual(demoteRes.status, "last_admin");
				const directUpdateExit = yield* Effect.exit(sql`update users set role = 'user' where id = 'real-admin'`);
				assert.isTrue(Exit.isFailure(directUpdateExit));

				// Adding a tab/newline-padded admin allows demoting real-admin (consistent with Accounts.roleFrom).
				yield* sql`insert into users (id, name, email, role, banned) values ('tab-admin', 'Tab', 'tab@test', ${"\tadmin\n"}, false)`;
				const demoteAllowed = yield* setUserRoleInDb(sql, "real-admin", "user");
				assert.strictEqual(demoteAllowed.status, "ok");

				// Deterministically queue banUserInDb and revokeUserSessionsInDb on the exact same user behind a row lock: zero deadlock.
				yield* sql`insert into users (id, name, email, role, banned) values ('victim', 'Victim', 'victim@test', 'user', false)`;
				yield* sql`insert into sessions (id, "userId") values ('s-v1', 'victim')`;
				yield* sql`insert into "oauthConsent" (id, "userId", "clientId") values ('c-v1', 'victim', 'claude')`;
				const pid = yield* Deferred.make<number>();
				const release = yield* Deferred.make<void>();
				const holder = yield* Effect.forkChild(
					sql.withTransaction(
						Effect.gen(function* () {
							yield* sql`select 1 from users where id = 'victim' for update`;
							const [me] = yield* sql<{ pid: number }>`select pg_backend_pid() as pid`;
							yield* Deferred.succeed(pid, me.pid);
							yield* Deferred.await(release);
						}),
					),
				);
				const holderPid = yield* Deferred.await(pid);

				const banFiber = yield* Effect.forkChild(banUserInDb(sql, { userId: "victim", reason: "race", days: null }));
				const signOutFiber = yield* Effect.forkChild(revokeUserSessionsInDb(sql, "victim"));
				yield* waitBlocked(sql, holderPid, 2).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
				yield* Fiber.join(holder);

				const [banRes, signOutRes] = yield* Effect.all([Fiber.join(banFiber), Fiber.join(signOutFiber)]);
				assert.strictEqual(banRes.status, "ok");
				assert.strictEqual(signOutRes._tag, "Some");
				assert.deepStrictEqual(yield* sql`select id from sessions where "userId" = 'victim'`, []);
				assert.deepStrictEqual(yield* sql`select id from "oauthConsent" where "userId" = 'victim'`, []);
			}),
		);
	});
});
