import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as AdminEvents from "../admin/AdminEvents.ts";
import { lockInvitesOf, normalize } from "../people/Invites.ts";
import { decodeRows } from "../runtime/Database.ts";
import type { MemberAccess, OrgAccess } from "./access.ts";

const MemberAccessSchema = Schema.Literals(["ask", "edit"]);
const OrgAccessSchema = Schema.Literals(["none", "ask"]);

const PendingInviteRow = Schema.Struct({
	workspace_id: Schema.String,
	access: MemberAccessSchema,
	invited_by: Schema.String,
});

const JoinedWorkspaceRow = Schema.Struct({
	workspace: Schema.String,
	access: MemberAccessSchema,
	org_access: OrgAccessSchema,
});

export type CancelledWorkspaceInvite = {
	workspace: string;
	access: MemberAccess;
	orgAccess: OrgAccess;
};

/**
 * Pending workspace memberships for emails with no account yet. Lowercase email; each row
 * becomes a `workspace_members` row at first sign-in (`joinInvitedWorkspaces`).
 */
export const migrateWorkspaceInvites = (sql: PgClient.PgClient) =>
	Effect.gen(function* () {
		yield* sql`
			create table if not exists workspace_invites (
				workspace_id text not null references workspaces (id) on delete cascade,
				email text not null,
				access text not null check (access in ('ask', 'edit')),
				invited_by text not null,
				created_at timestamptz not null default now(),
				primary key (workspace_id, email)
			)`;
		yield* sql`create index if not exists workspace_invites_email on workspace_invites (email)`;
	});

/**
 * A person's first sign-in, by link, by code or with Microsoft (auth/Auth.ts, after it
 * makes the account): each live workspace that invited their email gets them as a member,
 * with the access of the invite. The invites go.
 *
 * Workspaces open to everyone go to the activity log as "add-workspace-member", with the
 * person as the actor and `byInvite`: private workspaces are never named in the admin log.
 */
export const joinInvitedWorkspaces = (sql: PgClient.PgClient, events: AdminEvents.AdminEvents["Service"], user: { id: string; email: string }) =>
	sql
		.withTransaction(
			Effect.gen(function* () {
				const email = normalize(user.email);
				yield* lockInvitesOf(sql, email);
				const pending = yield* sql`
				delete from workspace_invites where email = ${email}
				returning workspace_id, access, invited_by`.pipe(decodeRows(PendingInviteRow));
				if (pending.length === 0) return;
				const workspaceIds = pending.map((row) => row.workspace_id);
				const accesses = pending.map((row) => row.access);
				const inviters = pending.map((row) => row.invited_by);
				const joined = yield* sql`
				with incoming as (
					select * from unnest(${workspaceIds}::text[], ${accesses}::text[], ${inviters}::text[])
						as t(workspace_id, access, invited_by)
				),
				added as (
					insert into workspace_members (workspace_id, user_id, access, added_by)
					select i.workspace_id, ${user.id}, i.access, i.invited_by
					from incoming i
						join workspaces w on w.id = i.workspace_id
					where w.deleted_at is null and w.owner_id <> ${user.id}
					on conflict (workspace_id, user_id) do nothing
					returning workspace_id, access
				)
				select added.workspace_id as workspace, added.access, w.org_access
				from added join workspaces w on w.id = added.workspace_id
				order by lower(w.name), w.id`.pipe(decodeRows(JoinedWorkspaceRow));
				for (const { workspace, access, org_access } of joined) {
					if (org_access !== "none") {
						yield* events.record({ actor: { id: user.id, email }, action: "add-workspace-member", target: user.id, after: { workspace, access, byInvite: true } });
					}
				}
			}),
		)
		.pipe(Effect.withSpan("Workspaces.joinInvitedWorkspaces"));
