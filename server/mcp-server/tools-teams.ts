import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { z } from "zod";
import { normalize } from "../people/Invites.ts";
import * as Teams from "../teams/Teams.ts";
import { defineMcpTool, formatToolFailure, McpToolError, type McpCallContext, type McpToolSpec, type ToolsetDef } from "./tool.ts";

const teamName = z.string().trim().min(1).max(80);
const teamDescription = z.string().trim().max(500);
const teamRole = z.enum(["member", "admin"]);
const emailCheck = z.email().max(320);

function teamActor(ctx: McpCallContext): Teams.Actor {
	return { id: ctx.principal.id, email: ctx.principal.email, origin: ctx.origin };
}

function compactTeamDetail(team: Teams.TeamDetail) {
	const { canOrganise: _o, canChangePeople: _c, description, ...rest } = team;
	return description !== "" ? { ...rest, description } : rest;
}

function compactTeamSummary(team: Teams.TeamSummary) {
	const { description, ...rest } = team;
	return description !== "" ? team : rest;
}

const saveTeamSchema = z
	.strictObject({
		teamId: z.string().trim().min(1).max(120).optional().describe("Omit to create; pass to update/archive/restore."),
		name: teamName.optional(),
		description: teamDescription.optional(),
		adminUserId: z.string().trim().min(1).max(120).optional().describe("Initial team admin user ID (create only)."),
		archived: z.boolean().optional().describe("Set true to archive or false to restore (update only)."),
	})
	.superRefine((value, ctx) => {
		if (value.teamId === undefined) {
			if (value.name === undefined) ctx.addIssue({ code: "custom", path: ["name"], message: "name is required when creating a team." });
			if (value.adminUserId === undefined) ctx.addIssue({ code: "custom", path: ["adminUserId"], message: "adminUserId is required when creating a team." });
			if (value.archived !== undefined) ctx.addIssue({ code: "custom", path: ["archived"], message: "archived can only be set when updating an existing team." });
			return;
		}
		if (value.adminUserId !== undefined) {
			ctx.addIssue({ code: "custom", path: ["adminUserId"], message: "adminUserId is only valid when creating a team; use set_team_members to change admins." });
		}
		if (value.name === undefined && value.description === undefined && value.archived === undefined) {
			ctx.addIssue({ code: "custom", message: "Provide name, description, or archived when updating a team." });
		}
	});

const updateExistingTeam = Effect.fn("McpTeams.updateExisting")(function* (input: z.infer<typeof saveTeamSchema>, ctx: McpCallContext) {
	const teams = yield* Teams.Teams;
	const actor = teamActor(ctx);
	const teamId = input.teamId ?? "";
	const hasMeta = input.name !== undefined || input.description !== undefined;
	let latest: Teams.TeamDetail | undefined;
	if (input.archived === false) latest = yield* teams.restore(actor, teamId);
	if (hasMeta) latest = yield* teams.update(actor, teamId, { name: input.name, description: input.description });
	if (input.archived === true) latest = yield* teams.archive(actor, teamId);
	if (latest === undefined) return yield* new McpToolError({ message: "No team changes provided." });
	return compactTeamDetail(latest);
});

/**
 * Team management tools (`teams` toolset) backed directly by server/teams/Teams.ts.
 */
export const TEAM_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_teams",
		toolset: "teams",
		title: "Get teams",
		description: "Lists all teams (including archived) when `teamId` is omitted, or returns full members, pending invites, and grant count for one `teamId`.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			teamId: z.string().trim().min(1).max(120).optional(),
		}),
		run: ({ teamId }, ctx) =>
			teamId === undefined
				? Teams.Teams.use((teams) => teams.list(teamActor(ctx))).pipe(Effect.map((list) => list.map(compactTeamSummary)))
				: Teams.Teams.use((teams) => teams.get(teamActor(ctx), teamId)).pipe(Effect.map(compactTeamDetail)),
	}),

	defineMcpTool({
		name: "save_team",
		toolset: "teams",
		title: "Create or update team",
		description:
			"Creates a team (omit `teamId`; emails `adminUserId`) or updates/archives/restores an existing team (pass `teamId`). Use delete_team to permanently delete an archived team.",
		access: "org:admin",
		mode: "write",
		openWorld: true,
		inputSchema: saveTeamSchema,
		run: (input, ctx) =>
			input.teamId === undefined
				? Teams.Teams.use((teams) =>
						teams.create(teamActor(ctx), {
							name: input.name ?? "",
							description: input.description ?? "",
							adminUserId: input.adminUserId ?? "",
						}),
					).pipe(Effect.map(compactTeamDetail))
				: updateExistingTeam(input, ctx),
	}),

	defineMcpTool({
		name: "set_team_members",
		toolset: "teams",
		title: "Add or update team members",
		description:
			"Batch-adds or updates team roles (`member` by default). Pass a user ID for an account or an email to add an existing account or create/update a pending team invite.",
		access: "org:admin",
		mode: "write",
		openWorld: true,
		inputSchema: z.strictObject({
			teamId: z.string().trim().min(1).max(120),
			members: z
				.array(
					z.strictObject({
						id: z.string().trim().min(1).max(320).describe("User ID or email address."),
						role: teamRole.default("member"),
					}),
				)
				.min(1)
				.max(100),
		}),
		run: ({ teamId, members }, ctx) =>
			Effect.gen(function* () {
				const teams = yield* Teams.Teams;
				const actor = teamActor(ctx);
				const updated: { id: string; role: "member" | "admin"; outcome: "updated" | "added" | "invited" }[] = [];
				const failed: { id: string; error: string }[] = [];
				for (const item of members) {
					if (item.id.includes("@")) {
						const parsed = emailCheck.safeParse(normalize(item.id));
						if (!parsed.success) {
							failed.push({ id: item.id, error: "Invalid email address." });
							continue;
						}
						const res = yield* Effect.exit(teams.invite(actor, teamId, parsed.data, item.role));
						if (Exit.isSuccess(res)) updated.push({ id: parsed.data, role: item.role, outcome: "added" in res.value ? "added" : "invited" });
						else failed.push({ id: parsed.data, error: formatToolFailure(Cause.squash(res.cause)) });
						continue;
					}
					const res = yield* Effect.exit(teams.setMember(actor, teamId, item.id, item.role));
					if (Exit.isSuccess(res)) updated.push({ id: item.id, role: item.role, outcome: "updated" });
					else failed.push({ id: item.id, error: formatToolFailure(Cause.squash(res.cause)) });
				}
				return { teamId, updated, failed };
			}),
	}),

	defineMcpTool({
		name: "remove_team_members",
		toolset: "teams",
		title: "Remove team members or invites",
		description: "Batch-removes members (by user ID) or cancels pending team invites (by email) from a team. Use delete_team to remove the team itself.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.strictObject({
			teamId: z.string().trim().min(1).max(120),
			ids: z.array(z.string().trim().min(1).max(320).describe("User ID or pending invited email.")).min(1).max(100),
		}),
		run: ({ teamId, ids }, ctx) =>
			Effect.gen(function* () {
				const teams = yield* Teams.Teams;
				const actor = teamActor(ctx);
				const removed: string[] = [];
				const failed: { id: string; error: string }[] = [];
				for (const rawId of ids) {
					if (rawId.includes("@")) {
						const parsed = emailCheck.safeParse(normalize(rawId));
						if (!parsed.success) {
							failed.push({ id: rawId, error: "Invalid email address." });
							continue;
						}
						const res = yield* Effect.exit(teams.cancelInvite(actor, teamId, parsed.data));
						if (Exit.isSuccess(res)) removed.push(parsed.data);
						else failed.push({ id: parsed.data, error: formatToolFailure(Cause.squash(res.cause)) });
						continue;
					}
					const res = yield* Effect.exit(teams.removeMember(actor, teamId, rawId));
					if (Exit.isSuccess(res)) removed.push(rawId);
					else failed.push({ id: rawId, error: formatToolFailure(Cause.squash(res.cause)) });
				}
				return { teamId, removed, failed };
			}),
	}),

	defineMcpTool({
		name: "delete_team",
		toolset: "teams",
		title: "Delete archived team",
		description: "Permanently deletes an archived team along with its members, invites, and workspace grants. Archive via save_team first.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.strictObject({
			teamId: z.string().trim().min(1).max(120),
		}),
		run: ({ teamId }, ctx) => Teams.Teams.use((teams) => teams.remove(teamActor(ctx), teamId)).pipe(Effect.as({ deleted: true, teamId })),
	}),
];

export const TEAMS_TOOLSET: ToolsetDef = {
	id: "teams",
	tools: TEAM_TOOLS,
	summarize: ({ hasWrites }) => (hasWrites ? "teams (inspect, create/update/archive, members, delete)" : "teams (read-only inspection)"),
	quickMapLines: ({ hasWrites }) => [
		hasWrites ? "- Teams: `get_teams`, `save_team`, `set_team_members`, `remove_team_members`, `delete_team`" : "- Teams (read-only): `get_teams`",
	],
	workflowSection: ({ hasWrites }) => {
		const lines = [
			"## 3. Team Maintenance",
			"- Call `get_teams` without `teamId` to list teams, then `get_teams({ teamId })` for members, pending invites, and Workspace grant counts.",
		];
		if (hasWrites) {
			lines.push(
				"- Create, rename, archive (`archived: true`), or restore (`archived: false`) via `save_team`.",
				"- Manage members and pending team invites in batches via `set_team_members` and `remove_team_members` (both accept user IDs and emails).",
				"- Permanently delete only already-archived teams via `delete_team`.",
			);
		}
		lines.push("");
		return lines;
	},
};
