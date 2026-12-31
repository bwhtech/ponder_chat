import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as PonderConfig from "../config.ts";
import { roleFrom } from "./Accounts.ts";
import { decodeRows } from "../runtime/Database.ts";
import type { TeamRole } from "../teams/access.ts";
import { TeamPlaceRow } from "../teams/rows.ts";
import { accessFrom, canShare, type MemberAccess, type OrgAccess } from "../workspaces/access.ts";
import type { CancelledWorkspaceInvite } from "../workspaces/invites.ts";

/**
 * Who may sign in. The pilot is invite-only: an email must be in `allowed_emails`
 * (scripts/invite.ts adds and removes them) or in CHAT_ALLOWED_EMAILS. CHAT_OPEN_SIGNUP=1
 * lets anyone in, for local development.
 *
 * A sign-in link is sent only to an allowed email, and a new account is created only for
 * one. The page says "check your email" either way, so it does not tell who is invited.
 */
export type Invite = { note?: string; invitedBy?: string | null; dailyCredits?: number | null };
export type TeamAssignment = { id: string; role: TeamRole };
export type WorkspaceAssignment = { id: string; access: MemberAccess };
export type BatchInvite = {
	note?: string;
	invitedBy: string;
	dailyCredits?: number | null;
	teams?: ReadonlyArray<TeamAssignment>;
	workspaces?: ReadonlyArray<WorkspaceAssignment>;
};
export type AppliedTeamInvite = { team: string; name: string; role: TeamRole };
export type AppliedWorkspaceInvite = { workspace: string; access: MemberAccess; orgAccess: OrgAccess };
export type BatchInviteResult = { taken: string[] } | { teams: AppliedTeamInvite[]; workspaces: AppliedWorkspaceInvite[] };

export class AssignmentRefused extends Schema.TaggedError<AssignmentRefused>()("AssignmentRefused", {
	reason: Schema.Literals(["team-unavailable", "workspace-unavailable"]),
}) {
	override get message() {
		return this.reason === "team-unavailable" ? "One or more selected teams are archived or no longer exist." : "One or more selected workspaces can no longer be shared.";
	}
}

const InviteRow = Schema.Struct({ email: Schema.String, note: Schema.String, created_at: Schema.Date });
const EmailRow = Schema.Struct({ email: Schema.String });
const LimitRow = Schema.Struct({ daily_credits: Schema.NullOr(Schema.Number) });
const CountRow = Schema.Struct({ count: Schema.Number });
const MemberAccessSchema = Schema.Literals(["ask", "edit"]);
const OrgAccessSchema = Schema.Literals(["none", "ask"]);
const TeamRow = Schema.Struct({ id: Schema.String, name: Schema.String });
const WorkspaceCheckRow = Schema.Struct({
	id: Schema.String,
	org_access: OrgAccessSchema,
	owner_id: Schema.String,
	member: Schema.NullOr(MemberAccessSchema),
	team: Schema.NullOr(MemberAccessSchema),
	role: Schema.NullOr(Schema.String),
});
const RemovedWorkspaceInviteRow = Schema.Struct({ workspace_id: Schema.String, access: MemberAccessSchema });
const CancelledWorkspaceInviteRow = Schema.Struct({ workspace: Schema.String, org_access: OrgAccessSchema, access: MemberAccessSchema });

export type InviteRow = typeof InviteRow.Type;

/** A team's pending invite of the email, cancelled with it (Invites.disallow). */
export type CancelledTeamInvite = typeof TeamPlaceRow.Type;
export type { CancelledWorkspaceInvite };
/** What Invites.disallow took: whether the email was invited, and its pending team and workspace invites. */
export type Removal = {
	invited: boolean;
	teamInvites: ReadonlyArray<CancelledTeamInvite>;
	workspaceInvites: ReadonlyArray<CancelledWorkspaceInvite>;
};

/**
 * In a transaction, the lock of this lowercase email's invites, held until it ends. Each
 * change to its allowed_emails or team_invites rows takes it before it reads them, so
 * they take turns: an invite, a cancel, a removal and the first sign-in's join.
 */
export const lockInvitesOf = (sql: PgClient.PgClient, email: string) => sql`select pg_advisory_xact_lock(hashtext(${`ponder-invite:${email}`}))`;

/**
 * After team invites of these lowercase emails went, under their locks: an email that only
 * team invites let in may no longer sign in. Not when an org admin invited it, another team
 * still invites it, or it has an account and signs in with it.
 */
export const closeWayIn = (sql: PgClient.PgClient, emails: ReadonlyArray<string>) => sql`
	delete from allowed_emails a where a.email in ${sql.in(emails)} and a.team_only
	and not exists (select 1 from team_invites i where i.email = a.email)
	and not exists (select 1 from users u where lower(u.email) = a.email)`;

/** An email as allowed_emails and team_invites keep it. */
export const normalize = (email: string) => email.trim().toLowerCase();

export class Invites extends Context.Service<
	Invites,
	{
		/** Creates and updates the `allowed_emails` table. */
		readonly migrate: Effect.Effect<void, SqlError>;
		readonly isAllowed: (email: string) => Effect.Effect<boolean, SqlError>;
		/**
		 * Invites an email, or updates the note of one invited before. An email that only
		 * teams invited becomes this invite: its inviter and its daily limit.
		 */
		readonly allow: (email: string, invite?: Invite) => Effect.Effect<void, SqlError>;
		/**
		 * Atomically invites a batch of emails with optional team and workspace assignments.
		 * Refuses if any email is already taken, or if any team is archived/missing or any
		 * workspace cannot be shared by `invitedBy`.
		 */
		readonly allowMany: (emails: ReadonlyArray<string>, invite: BatchInvite) => Effect.Effect<BatchInviteResult, AssignmentRefused | SqlError>;
		/** Sets the daily limit an invited person starts with; null for the default. False when the email was not invited. */
		readonly setInviteCredits: (email: string, credits: number | null) => Effect.Effect<boolean, SqlError>;
		/** The daily limit of the invite of this lowercase email; none when there is no such invite, null for the default. */
		readonly inviteCredits: (email: string) => Effect.Effect<Option.Option<number | null>, SqlError>;
		/**
		 * On a person's first sign-in (Auth.ts): the daily limit from their invite becomes
		 * their own limit. Later changes are made to the person, not the invite.
		 */
		readonly applyInvite: (user: { id: string; email: string }) => Effect.Effect<void, SqlError>;
		/**
		 * Takes the email out, with its pending team invites: without the email they could
		 * never be used. The caller logs them (as "cancel-team-invite").
		 */
		readonly disallow: (email: string) => Effect.Effect<Removal, SqlError>;
		/** Whether this lowercase email was invited. */
		readonly invited: (email: string) => Effect.Effect<boolean, SqlError>;
		/** Of these lowercase emails, those invited already (not by teams only) or with an account. */
		readonly taken: (emails: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>, SqlError>;
		/** Invites that have no account yet, for the sidebar's count. */
		readonly waiting: Effect.Effect<number, SqlError>;
		/** Every invite, oldest first. */
		readonly list: Effect.Effect<ReadonlyArray<InviteRow>, SqlError>;
	}
>()("ponder/people/Invites") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const config = yield* PonderConfig.PonderConfig;
	const fromEnv = new Set(config.allowedEmails);

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists allowed_emails (
				email text primary key,
				note text not null default '',
				created_at timestamptz not null default now()
			)`;
		// Who invited them (a user id; null for scripts/invite.ts), and their own daily limit, if any.
		yield* sql`alter table allowed_emails add column if not exists invited_by text`;
		yield* sql`alter table allowed_emails add column if not exists daily_credits integer`;
		// True when only team invites put the email here (teams/Teams.ts). An org admin's own invite sets it to false.
		yield* sql`alter table allowed_emails add column if not exists team_only boolean not null default false`;
	});

	const findLimit = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: LimitRow,
		execute: (email) => sql`select daily_credits from allowed_emails where email = ${email}`,
	});
	const findTaken = SqlSchema.findAll({
		Request: Schema.Array(Schema.String),
		Result: EmailRow,
		execute: (emails) => sql`
			select email from allowed_emails where email in ${sql.in(emails)} and not team_only
			union select lower(email) from users where lower(email) in ${sql.in(emails)}`,
	});
	const countWaiting = SqlSchema.findOne({
		Request: Schema.Void,
		Result: CountRow,
		execute: () => sql`
			select count(*)::int as count from allowed_emails a where not exists (select 1 from users u where lower(u.email) = a.email)`,
	});
	const findAll = SqlSchema.findAll({
		Request: Schema.Void,
		Result: InviteRow,
		execute: () => sql`select email, note, created_at from allowed_emails order by created_at`,
	});

	const invited = Effect.fn("Invites.invited")(function* (email: string) {
		const rows = yield* sql`select 1 from allowed_emails where email = ${email}`;
		return rows.length > 0;
	});

	const isAllowed = Effect.fn("Invites.isAllowed")(function* (email: string) {
		const normalized = normalize(email);
		if (config.openSignup || fromEnv.has(normalized)) return true;
		return yield* invited(normalized);
	});

	const allow = Effect.fn("Invites.allow")(function* (email: string, { note = "", invitedBy = null, dailyCredits = null }: Invite = {}) {
		const normalized = normalize(email);
		yield* sql.withTransaction(
			Effect.andThen(
				lockInvitesOf(sql, normalized),
				sql`
					insert into allowed_emails (email, note, invited_by, daily_credits)
					values (${normalized}, ${note}, ${invitedBy}, ${dailyCredits})
					on conflict (email) do update set
						note = excluded.note,
						invited_by = case when allowed_emails.team_only then excluded.invited_by else allowed_emails.invited_by end,
						daily_credits = case when allowed_emails.team_only then excluded.daily_credits else allowed_emails.daily_credits end,
						team_only = false`,
			),
		);
	});

	const allowMany = Effect.fn("Invites.allowMany")(function* (
		emails: ReadonlyArray<string>,
		{ note = "", invitedBy, dailyCredits = null, teams = [], workspaces = [] }: BatchInvite,
	) {
		const sortedEmails = [...new Set(emails.map(normalize))].sort();
		if (!sortedEmails.length) return { teams: [], workspaces: [] } satisfies BatchInviteResult;
		const uniqueTeams = [...new Map(teams.map((entry) => [entry.id, entry.role])).entries()].sort(([a], [b]) => a.localeCompare(b));
		const uniqueWorkspaces = [...new Map(workspaces.map((entry) => [entry.id, entry.access])).entries()].sort(([a], [b]) => a.localeCompare(b));

		return yield* sql.withTransaction(
			Effect.gen(function* () {
				// Lock order across the codebase: emails (advisory) -> workspaces -> teams.
				for (const email of sortedEmails) yield* lockInvitesOf(sql, email);

				const existing = yield* findTaken(sortedEmails).pipe(Effect.catchTags({ SchemaError: Effect.die }));
				if (existing.length) return { taken: existing.map((row) => row.email) } satisfies BatchInviteResult;

				const appliedWorkspaces: AppliedWorkspaceInvite[] = [];
				if (uniqueWorkspaces.length) {
					const workspaceIds = uniqueWorkspaces.map(([id]) => id);
					const wsRows = yield* sql`
						select w.id, w.org_access, w.owner_id, m.access as member,
							(
								select max(g.access)
								from team_members tm
									join teams t on t.id = tm.team_id and t.archived_at is null
									join workspace_teams g on g.team_id = tm.team_id
								where tm.user_id = ${invitedBy} and g.workspace_id = w.id
							) as team,
							(select role from users where id = ${invitedBy}) as role
						from workspaces w
							left join workspace_members m on m.workspace_id = w.id and m.user_id = ${invitedBy}
						where w.id in ${sql.in(workspaceIds)} and w.deleted_at is null
						order by w.id
						for share of w`.pipe(decodeRows(WorkspaceCheckRow));
					if (wsRows.length !== workspaceIds.length) return yield* new AssignmentRefused({ reason: "workspace-unavailable" });
					const accessById = new Map(uniqueWorkspaces);
					for (const row of wsRows) {
						const admin = roleFrom(row.role) === "admin";
						const viewerAccess = accessFrom({ orgAccess: row.org_access, ownerId: row.owner_id, member: row.member, team: row.team }, invitedBy, admin);
						if (!canShare(viewerAccess)) return yield* new AssignmentRefused({ reason: "workspace-unavailable" });
						appliedWorkspaces.push({ workspace: row.id, access: accessById.get(row.id)!, orgAccess: row.org_access });
					}
				}

				const appliedTeams: AppliedTeamInvite[] = [];
				if (uniqueTeams.length) {
					const teamIds = uniqueTeams.map(([id]) => id);
					const teamRows = yield* sql`
						select id, name from teams
						where id in ${sql.in(teamIds)} and archived_at is null
						order by id
						for share`.pipe(decodeRows(TeamRow));
					if (teamRows.length !== teamIds.length) return yield* new AssignmentRefused({ reason: "team-unavailable" });
					const roleById = new Map(uniqueTeams);
					for (const row of teamRows) appliedTeams.push({ team: row.id, name: row.name, role: roleById.get(row.id)! });
				}

				for (const email of sortedEmails) {
					yield* sql`
						insert into allowed_emails (email, note, invited_by, daily_credits)
						values (${email}, ${note}, ${invitedBy}, ${dailyCredits})
						on conflict (email) do update set
							note = excluded.note,
							invited_by = case when allowed_emails.team_only then excluded.invited_by else allowed_emails.invited_by end,
							daily_credits = case when allowed_emails.team_only then excluded.daily_credits else allowed_emails.daily_credits end,
							team_only = false`;
				}

				if (appliedTeams.length) {
					const teamIds: string[] = [];
					const inviteEmails: string[] = [];
					const roles: string[] = [];
					for (const email of sortedEmails) {
						for (const { team, role } of appliedTeams) {
							teamIds.push(team);
							inviteEmails.push(email);
							roles.push(role);
						}
					}
					yield* sql`
						insert into team_invites (team_id, email, role, invited_by)
						select t, e, r, ${invitedBy}
						from unnest(${teamIds}::text[], ${inviteEmails}::text[], ${roles}::text[]) as v(t, e, r)
						on conflict (team_id, email) do update set role = excluded.role`;
					yield* sql`update teams set updated_at = now() where id in ${sql.in(appliedTeams.map((entry) => entry.team))}`;
				}

				if (appliedWorkspaces.length) {
					const workspaceIds: string[] = [];
					const inviteEmails: string[] = [];
					const accesses: string[] = [];
					for (const email of sortedEmails) {
						for (const { workspace, access } of appliedWorkspaces) {
							workspaceIds.push(workspace);
							inviteEmails.push(email);
							accesses.push(access);
						}
					}
					yield* sql`
						insert into workspace_invites (workspace_id, email, access, invited_by)
						select w, e, a, ${invitedBy}
						from unnest(${workspaceIds}::text[], ${inviteEmails}::text[], ${accesses}::text[]) as v(w, e, a)
						on conflict (workspace_id, email) do update set access = excluded.access`;
					yield* sql`update workspaces set updated_at = now() where id in ${sql.in(appliedWorkspaces.map((entry) => entry.workspace))}`;
				}

				return { teams: appliedTeams, workspaces: appliedWorkspaces } satisfies BatchInviteResult;
			}),
		);
	});

	const setInviteCredits = Effect.fn("Invites.setInviteCredits")(function* (email: string, credits: number | null) {
		const rows = yield* sql`update allowed_emails set daily_credits = ${credits} where email = ${normalize(email)} returning email`;
		return rows.length > 0;
	});

	const inviteCredits = Effect.fn("Invites.inviteCredits")(function* (email: string) {
		const row = yield* findLimit(email).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found) => found.daily_credits);
	});

	const applyInvite = Effect.fn("Invites.applyInvite")(function* (user: { id: string; email: string }) {
		yield* sql`
			insert into credit_limits (user_id, daily_credits)
			select ${user.id}, daily_credits from allowed_emails
			where email = ${normalize(user.email)} and daily_credits is not null
			on conflict (user_id) do nothing`;
	});

	const disallow = Effect.fn("Invites.disallow")(function* (email: string) {
		const normalized = normalize(email);
		return yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* lockInvitesOf(sql, normalized);
				// The teams' and workspaces' rows are not locked: one removal can touch many, in any order.
				const teamInvites = yield* sql`
					with gone as (delete from team_invites where email = ${normalized} returning team_id, role)
					select teams.id as team, teams.name, gone.role from gone join teams on teams.id = gone.team_id order by teams.name`.pipe(decodeRows(TeamPlaceRow));
				const removedWorkspaces = yield* sql`
					delete from workspace_invites where email = ${normalized}
					returning workspace_id, access`.pipe(decodeRows(RemovedWorkspaceInviteRow));
				const workspaceInvites: CancelledWorkspaceInvite[] = removedWorkspaces.length
					? yield* sql`
						select w.id as workspace, w.org_access, wi.access
						from unnest(${removedWorkspaces.map((row) => row.workspace_id)}::text[], ${removedWorkspaces.map((row) => row.access)}::text[]) as wi(workspace_id, access)
							join workspaces w on w.id = wi.workspace_id
						order by lower(w.name), w.id`.pipe(
							decodeRows(CancelledWorkspaceInviteRow),
							Effect.map((list) => list.map((row): CancelledWorkspaceInvite => ({ workspace: row.workspace, access: row.access, orgAccess: row.org_access }))),
						)
					: [];
				const rows = yield* sql`delete from allowed_emails where email = ${normalized} returning email`;
				return { invited: rows.length > 0, teamInvites, workspaceInvites } satisfies Removal;
			}),
		);
	});

	const taken = Effect.fn("Invites.taken")(function* (emails: ReadonlyArray<string>) {
		if (!emails.length) return [];
		const rows = yield* findTaken(emails).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return rows.map((row) => row.email);
	});

	const waiting = countWaiting(undefined).pipe(
		Effect.map((row) => row.count),
		Effect.catchTags({ SchemaError: Effect.die, NoSuchElementError: Effect.die }),
		Effect.withSpan("Invites.waiting"),
	);

	const list = findAll(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }), Effect.withSpan("Invites.list"));

	return Invites.of({ migrate, isAllowed, allow, allowMany, setInviteCredits, inviteCredits, applyInvite, disallow, invited, taken, waiting, list });
});

export const layer = Layer.effect(Invites, make);
