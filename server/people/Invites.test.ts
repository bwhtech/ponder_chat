/**
 * Invites on a real Postgres (TEST_DATABASE_URL, vitest.config.ts): who may sign in, the
 * limit an invite gives a new account, and the emails that are taken.
 *
 * The test runs in a schema of its own (search_path), which the last test drops: the
 * users table is Better Auth's, and other test files make and drop a smaller one of their
 * own at the same time.
 */
import { assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PonderConfig from "../config.ts";
import * as Branding from "../branding/Branding.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as Notify from "../notify/Notify.ts";
import * as Database from "../runtime/Database.ts";
import * as Http from "../runtime/Http.ts";
import * as Settings from "../settings/Settings.ts";
import { migrateTeams } from "../teams/tables.ts";
import { joinInvitedWorkspaces, migrateWorkspaceInvites } from "../workspaces/invites.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Accounts from "./Accounts.ts";
import * as Invites from "./Invites.ts";
import { migrateOnboarding, onboarding } from "./onboarding.ts";

const run = Math.random().toString(36).slice(2, 10);
const schema = `test_invites_${run}`;
const base = process.env.TEST_DATABASE_URL;
const url = base && `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;
const fromEnv = `env-${run}@example.invalid`;
const invitesLayer = (env: Record<string, string>) =>
	Layer.mergeAll(Invites.layer, Accounts.layer, Credits.layer, AdminEvents.layer).pipe(
		Layer.provideMerge(Layer.mergeAll(ExtraCredits.layer, Settings.layer, Notify.layer, Branding.defaults())),
		Layer.provideMerge(Layer.mergeAll(Database.layer, Http.layer)),
		Layer.provide(PonderConfig.layerFromEnv({ ...(url ? { DATABASE_URL: url } : {}), ...env })),
	);

const ana = `Ana-${run}@Example.invalid`;
const anaId = `test-ana-${run}`;

describe.skipIf(!base)("Invites", () => {
	it.layer(invitesLayer({ CHAT_ALLOWED_EMAILS: ` ${fromEnv.toUpperCase()} , ` }), { excludeTestServices: true })((it) => {
		it.effect("migrates twice without a change", () =>
			Effect.gen(function* () {
				const invites = yield* Invites.Invites;
				const sql = yield* PgClient.PgClient;
				yield* sql`create schema ${sql.literal(schema)}`;
				yield* invites.migrate;
				yield* invites.migrate;
				yield* Credits.Credits.use((credits) => credits.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* sql`create table users (id text primary key, name text, email text, role text, "createdAt" timestamptz not null default now(), "updatedAt" timestamptz not null default now())`;
				// disallow cancels team and workspace invites too.
				yield* sql`
					create table workspaces (
						id text primary key,
						org_access text not null default 'none',
						owner_id text not null default '',
						name text not null default '',
						updated_at timestamptz not null default now(),
						deleted_at timestamptz
					)`;
				yield* sql`
					create table workspace_members (
						workspace_id text not null references workspaces (id) on delete cascade,
						user_id text not null references users (id) on delete cascade,
						access text not null check (access in ('ask', 'edit')),
						added_by text not null,
						added_at timestamptz not null default now(),
						primary key (workspace_id, user_id)
					)`;
				yield* migrateWorkspaceInvites(sql);
				yield* migrateTeams(sql);
			}),
		);

		it.effect("grandfathers existing accounts and active admin roles only once", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const state = onboarding(sql);
				const isolated = sql.literal(`test_onboarding_${run}`);
				yield* sql.withTransaction(
					Effect.gen(function* () {
						yield* sql`create schema ${isolated}`;
						yield* sql`set local search_path to ${isolated}`;
						yield* sql`create table users (id text primary key, role text)`;
						yield* sql`create table workspaces (id text primary key)`;
						yield* migrateTeams(sql);
						yield* sql`insert into users values ('lead', 'user'), ('former', null), ('org', 'user, admin')`;
						yield* sql`insert into teams (id, name, created_by, archived_at) values ('a', 'A', 'org', null), ('b', 'B', 'org', now())`;
						yield* sql`insert into team_members (team_id, user_id, role, added_by) values ('a', 'lead', 'admin', 'org'), ('b', 'former', 'admin', 'org')`;
						yield* migrateOnboarding(sql);
						yield* sql`insert into users values ('new', 'admin')`;
						yield* sql`update users set role = 'admin' where id = 'lead'`;
						yield* migrateOnboarding(sql);
						assert.deepStrictEqual((yield* state.seen("lead")).sort(), ["chat", "team"]);
						assert.deepStrictEqual(yield* state.seen("former"), ["chat"]);
						assert.deepStrictEqual((yield* state.seen("org")).sort(), ["chat", "org"]);
						assert.deepStrictEqual(yield* state.seen("new"), []);
						yield* state.dismiss("new", "org");
						yield* state.dismiss("new", "org");
						assert.deepStrictEqual(yield* state.seen("new"), ["org"]);
						yield* sql`drop schema ${isolated} cascade`;
					}),
				);
			}),
		);

		it.effect("lets in invited emails, whatever their case, and those of CHAT_ALLOWED_EMAILS", () =>
			Effect.gen(function* () {
				const invites = yield* Invites.Invites;
				assert.isFalse(yield* invites.isAllowed(ana));
				yield* invites.allow(` ${ana} `, { note: "Pilot", dailyCredits: 3000, invitedBy: "test-admin" });
				assert.isTrue(yield* invites.isAllowed(ana.toUpperCase()));
				assert.isTrue(yield* invites.invited(ana.toLowerCase()));
				assert.isTrue(yield* invites.isAllowed(fromEnv));
				assert.isFalse(yield* invites.invited(fromEnv));
				assert.deepStrictEqual(yield* invites.inviteCredits(ana.toLowerCase()), Option.some(3000));
				// A second invite keeps the limit and changes the note.
				yield* invites.allow(ana, { note: "Group 2", dailyCredits: 10 });
				assert.deepStrictEqual(yield* invites.inviteCredits(ana.toLowerCase()), Option.some(3000));
				const row = (yield* invites.list).find((one) => one.email === ana.toLowerCase());
				assert.strictEqual(row?.note, "Group 2");
			}),
		);

		it.effect("gives a new account the limit of its invite, once", () =>
			Effect.gen(function* () {
				const invites = yield* Invites.Invites;
				const accounts = yield* Accounts.Accounts;
				const sql = yield* PgClient.PgClient;
				const waiting = yield* invites.waiting;
				assert.deepStrictEqual(yield* invites.taken([ana.toLowerCase(), `free-${run}@example.invalid`]), [ana.toLowerCase()]);
				yield* sql`insert into users (id, name, email, role) values (${anaId}, 'Ana', ${ana}, 'user')`;
				assert.strictEqual(yield* invites.waiting, waiting - 1);
				yield* invites.applyInvite({ id: anaId, email: ana });
				assert.deepStrictEqual(yield* Credits.Credits.use((credits) => credits.ownLimit(anaId)), Option.some(3000));
				yield* invites.setInviteCredits(ana, 5);
				yield* invites.applyInvite({ id: anaId, email: ana });
				assert.deepStrictEqual(yield* Credits.Credits.use((credits) => credits.ownLimit(anaId)), Option.some(3000));

				// The account, by id or by email, and its role.
				assert.isTrue(yield* accounts.hasAccount(anaId));
				assert.isTrue(yield* accounts.hasAccount(ana.toUpperCase()));
				assert.deepStrictEqual(yield* accounts.idOfEmail(` ${ana.toUpperCase()} `), Option.some(anaId));
				assert.deepStrictEqual(yield* accounts.emailOf(anaId), Option.some(ana));
				assert.strictEqual(yield* accounts.roleOf(anaId), "user");
				assert.isTrue(yield* accounts.setRole(ana.toUpperCase(), "admin"));
				assert.isTrue(yield* accounts.isAdmin(anaId));
				assert.isTrue((yield* accounts.listAdmins).some((one) => one.email === ana));
				assert.isFalse(yield* accounts.setRole(`nobody-${run}@example.invalid`, "admin"));
				assert.strictEqual(yield* accounts.roleOf(`nobody-${run}`), "user");
			}),
		);

		it.effect("takes back an invite", () =>
			Effect.gen(function* () {
				const invites = yield* Invites.Invites;
				assert.deepStrictEqual(yield* invites.disallow(ana.toUpperCase()), { invited: true, teamInvites: [], workspaceInvites: [] });
				assert.deepStrictEqual(yield* invites.disallow(ana), { invited: false, teamInvites: [], workspaceInvites: [] });
				assert.isFalse(yield* invites.isAllowed(ana));
				assert.isFalse(yield* invites.setInviteCredits(ana, 5));
				assert.deepStrictEqual(yield* invites.inviteCredits(ana.toLowerCase()), Option.none());
			}),
		);

		it.effect("assigns teams and shareable workspaces on invite, refuses unavailable ones, joins on sign-in, and cleans up on cancel", () =>
			Effect.gen(function* () {
				const invites = yield* Invites.Invites;
				const events = yield* AdminEvents.AdminEvents;
				const sql = yield* PgClient.PgClient;
				const adminId = `admin-${run}`;
				const otherId = `other-${run}`;
				const invitedA = `assign-a-${run}@example.invalid`;
				const invitedB = `assign-b-${run}@example.invalid`;
				yield* sql`insert into users (id, name, email, role) values (${adminId}, 'Admin', ${`admin-${run}@example.invalid`}, 'admin'), (${otherId}, 'Other', ${`other-${run}@example.invalid`}, 'user')`;
				yield* sql`insert into teams (id, name, created_by, archived_at) values ('t-open', 'Ops', ${adminId}, null), ('t-arch', 'Old', ${adminId}, now())`;
				yield* sql`
					insert into workspaces (id, org_access, owner_id, name) values
						('w-org', 'ask', ${otherId}, 'Handbook'),
						('w-own', 'none', ${adminId}, 'Admin Private'),
						('w-other', 'none', ${otherId}, 'Other Private')`;

				// Refuses another person's private workspace without inviting anyone.
				const badWs = yield* Effect.flip(invites.allowMany([invitedA], { invitedBy: adminId, workspaces: [{ id: "w-other", access: "ask" }] }));
				assert.strictEqual(badWs._tag, "AssignmentRefused");
				assert.strictEqual(badWs.reason, "workspace-unavailable");
				assert.isFalse(yield* invites.invited(invitedA));

				// Refuses an archived team without inviting anyone.
				const badTeam = yield* Effect.flip(invites.allowMany([invitedA], { invitedBy: adminId, teams: [{ id: "t-arch", role: "member" }] }));
				assert.strictEqual(badTeam._tag, "AssignmentRefused");
				assert.strictEqual(badTeam.reason, "team-unavailable");
				assert.isFalse(yield* invites.invited(invitedA));

				// Invites two emails with active team + own private workspace + org workspace.
				const saved = yield* invites.allowMany([invitedA, invitedB], {
					invitedBy: adminId,
					note: "Onboarding",
					dailyCredits: 400,
					teams: [{ id: "t-open", role: "admin" }],
					workspaces: [
						{ id: "w-org", access: "edit" },
						{ id: "w-own", access: "ask" },
					],
				});
				assert.isFalse("taken" in saved);
				if ("taken" in saved) return;
				assert.deepStrictEqual(saved.teams, [{ team: "t-open", name: "Ops", role: "admin" }]);
				assert.deepStrictEqual(saved.workspaces, [
					{ workspace: "w-org", access: "edit", orgAccess: "ask" },
					{ workspace: "w-own", access: "ask", orgAccess: "none" },
				]);

				// First sign-in joins invited workspaces and clears pending rows, logging only org-wide ones.
				const userAId = `user-a-${run}`;
				yield* sql`insert into users (id, name, email, role) values (${userAId}, 'A', ${invitedA}, 'user')`;
				yield* joinInvitedWorkspaces(sql, events, { id: userAId, email: invitedA });
				const memberships = yield* sql<{ workspace_id: string; access: string }>`
					select workspace_id, access from workspace_members where user_id = ${userAId} order by workspace_id`;
				assert.deepStrictEqual(memberships, [
					{ workspace_id: "w-org", access: "edit" },
					{ workspace_id: "w-own", access: "ask" },
				]);
				const logged = yield* events.list({ people: [userAId], limit: 10 });
				assert.deepStrictEqual(
					logged.map((e) => [e.action, e.after]),
					[["add-workspace-member", { workspace: "w-org", access: "edit", byInvite: true }]],
				);

				// Cancelling invitedB removes allowed_emails, team_invites, and workspace_invites.
				const removed = yield* invites.disallow(invitedB);
				assert.isTrue(removed.invited);
				assert.deepStrictEqual(removed.teamInvites, [{ team: "t-open", name: "Ops", role: "admin" }]);
				assert.deepStrictEqual(removed.workspaceInvites, [
					{ workspace: "w-own", access: "ask", orgAccess: "none" },
					{ workspace: "w-org", access: "edit", orgAccess: "ask" },
				]);
				assert.lengthOf(yield* sql`select 1 from workspace_invites where email = ${invitedB}`, 0);
				assert.lengthOf(yield* sql`select 1 from team_invites where email = ${invitedB}`, 0);
			}),
		);

		it.effect("drops the test's schema", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`drop schema ${sql.literal(schema)} cascade`;
			}),
		);
	});

	it.layer(invitesLayer({ CHAT_OPEN_SIGNUP: "1" }), { excludeTestServices: true })((it) => {
		it.effect("lets anyone in with CHAT_OPEN_SIGNUP=1", () =>
			Effect.gen(function* () {
				assert.isTrue(yield* Invites.Invites.use((invites) => invites.isAllowed(`anyone-${run}@example.invalid`)));
			}),
		);
	});
});
