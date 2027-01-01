import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { z } from "zod";
import { normalize } from "../people/Invites.ts";
import * as Teams from "../teams/Teams.ts";
import { defineMcpTool, formatToolFailure, type McpCallContext, type McpToolSpec } from "./tool.ts";

const teamName = z.string().trim().min(1).max(80);
const teamDescription = z.string().trim().max(500);
const teamRole = z.enum(["member", "admin"]);

function teamActor(ctx: McpCallContext): Teams.Actor {
	return { id: ctx.principal.id, email: ctx.principal.email, origin: ctx.origin };
}

/**
 * Team management tools backed directly by server/teams/Teams.ts (which enforces
 * server/teams/access.ts itself). Batch member and invite tools simplify bulk org management.
 */
export const TEAM_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "list_teams",
		title: "List teams",
		description: "Lists all teams in the organisation (including archived teams) with member and invite counts.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: (_input, ctx) => Teams.Teams.use((teams) => teams.list(teamActor(ctx))),
	}),

	defineMcpTool({
		name: "get_team",
		title: "Get team details",
		description: "Returns a team's details, members, roles, pending invites, and workspace grant count.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
		}),
		run: ({ teamId }, ctx) => Teams.Teams.use((teams) => teams.get(teamActor(ctx), teamId)),
	}),

	defineMcpTool({
		name: "create_team",
		title: "Create team",
		description: "Creates a new team and assigns its initial team admin.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			name: teamName,
			description: teamDescription.default(""),
			adminUserId: z.string().trim().min(1).max(120).describe("User ID of the team's first admin (must have an active account)."),
		}),
		run: (input, ctx) => Teams.Teams.use((teams) => teams.create(teamActor(ctx), input)),
	}),

	defineMcpTool({
		name: "update_team",
		title: "Update team",
		description: "Renames a team or updates its description.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
			name: teamName.optional(),
			description: teamDescription.optional(),
		}),
		run: ({ teamId, name, description }, ctx) => Teams.Teams.use((teams) => teams.update(teamActor(ctx), teamId, { name, description })),
	}),

	defineMcpTool({
		name: "set_team_members",
		title: "Add or update team members",
		description: "Adds users to a team or updates their team role ('member' or 'admin') for 1 to 100 users in one batch.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
			members: z
				.array(z.object({ userId: z.string().trim().min(1).max(120), role: teamRole.default("member") }))
				.min(1)
				.max(100),
		}),
		run: ({ teamId, members }, ctx) =>
			Effect.gen(function* () {
				const teams = yield* Teams.Teams;
				const actor = teamActor(ctx);
				const updated: { userId: string; role: "member" | "admin" }[] = [];
				const failed: { userId: string; error: string }[] = [];
				for (const item of members) {
					const outcome = yield* Effect.exit(teams.setMember(actor, teamId, item.userId, item.role));
					if (Exit.isSuccess(outcome)) updated.push(item);
					else failed.push({ userId: item.userId, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { teamId, updated, failed };
			}),
	}),

	defineMcpTool({
		name: "remove_team_members",
		title: "Remove team members",
		description: "Removes 1 to 100 users from a team in one batch.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
			userIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
		}),
		run: ({ teamId, userIds }, ctx) =>
			Effect.gen(function* () {
				const teams = yield* Teams.Teams;
				const actor = teamActor(ctx);
				const removed: string[] = [];
				const failed: { userId: string; error: string }[] = [];
				for (const userId of userIds) {
					const outcome = yield* Effect.exit(teams.removeMember(actor, teamId, userId));
					if (Exit.isSuccess(outcome)) removed.push(userId);
					else failed.push({ userId, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { teamId, removed, failed };
			}),
	}),

	defineMcpTool({
		name: "invite_to_team",
		title: "Invite emails to team",
		description: "Adds existing accounts immediately or creates pending team invites for 1 to 100 email addresses in one batch.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
			invites: z
				.array(z.object({ email: z.string().transform(normalize).pipe(z.email().max(320)), role: teamRole.default("member") }))
				.min(1)
				.max(100),
		}),
		run: ({ teamId, invites }, ctx) =>
			Effect.gen(function* () {
				const teams = yield* Teams.Teams;
				const actor = teamActor(ctx);
				const results: { email: string; outcome: "added" | "invited" }[] = [];
				const failed: { email: string; error: string }[] = [];
				for (const item of invites) {
					const res = yield* Effect.exit(teams.invite(actor, teamId, item.email, item.role));
					if (Exit.isSuccess(res)) {
						results.push({ email: item.email, outcome: "added" in res.value ? "added" : "invited" });
					} else {
						failed.push({ email: item.email, error: formatToolFailure(Cause.squash(res.cause)) });
					}
				}
				return { teamId, results, failed };
			}),
	}),

	defineMcpTool({
		name: "cancel_team_invite",
		title: "Cancel team invite",
		description: "Cancels a pending team invite for an email address.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			teamId: z.string().trim().min(1).max(120),
			email: z.string().transform(normalize).pipe(z.email().max(320)),
		}),
		run: ({ teamId, email }, ctx) => Teams.Teams.use((teams) => teams.cancelInvite(teamActor(ctx), teamId, email)),
	}),

	defineMcpTool({
		name: "archive_team",
		title: "Archive team",
		description: "Archives an active team so its workspace grants pause and membership is frozen until restored.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		idempotent: true,
		inputSchema: z.object({ teamId: z.string().trim().min(1).max(120) }),
		run: ({ teamId }, ctx) => Teams.Teams.use((teams) => teams.archive(teamActor(ctx), teamId)),
	}),

	defineMcpTool({
		name: "restore_team",
		title: "Restore archived team",
		description: "Restores an archived team and reactivates its workspace grants.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({ teamId: z.string().trim().min(1).max(120) }),
		run: ({ teamId }, ctx) => Teams.Teams.use((teams) => teams.restore(teamActor(ctx), teamId)),
	}),

	defineMcpTool({
		name: "delete_team",
		title: "Delete archived team",
		description: "Permanently deletes an archived team along with its members, invites, and workspace grants.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({ teamId: z.string().trim().min(1).max(120) }),
		run: ({ teamId }, ctx) => Teams.Teams.use((teams) => teams.remove(teamActor(ctx), teamId)).pipe(Effect.as({ deleted: true, teamId })),
	}),
];
